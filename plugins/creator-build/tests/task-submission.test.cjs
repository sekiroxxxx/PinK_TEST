'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { waitForSubmittedTask, followSubmittedTask } = require('../executor/core/execution/task-submission');

test('rechecks a known task after one native queue timeout', async () => {
    const reads = [];
    const error = Object.assign(new Error('等待超时'), { stage: 'builder-queue-read' });
    const task = await followSubmittedTask({
        id: 'owned',
        async read(id) {
            reads.push(id);
            if (reads.length === 1) throw error;
            return { task: { id, state: 'success' }, settled: true };
        },
        pause: async () => {},
        onReceipt() {},
    });
    assert.equal(task.state, 'success');
    assert.deepEqual(reads, ['owned', 'owned']);
    let attempts = 0;
    await assert.rejects(followSubmittedTask({
        id: 'owned', read: async () => { attempts++; throw error; },
        pause: async () => {}, onReceipt: () => assert.fail('no receipt'),
    }), error);
    assert.equal(attempts, 2);
});

test('a known task stays owned beyond three minutes and waits for the queue to settle', async () => {
    let elapsed = 0;
    const seen = [];
    const final = await followSubmittedTask({
        id: 'owned',
        async read(id) {
            assert.equal(id, 'owned');
            return { task: { id, state: elapsed < 200000 ? 'running' : 'success' }, settled: elapsed >= 201000 };
        },
        pause: async ms => { elapsed += ms; },
        onReceipt: receipt => seen.push(receipt.state),
    });
    assert.equal(elapsed, 201000);
    assert.deepEqual(seen.slice(-3), ['running', 'success', 'success']);
    assert.equal(final.state, 'success');
    await assert.rejects(followSubmittedTask({ id: 'owned', read: async () => ({ task: { id: 'unrelated' }, settled: true }),
        onReceipt: () => assert.fail('must not adopt another task') }), { code: 'BUILD_TASK_SCOPE_MISMATCH' });
});

test('only continuous disagreement consumes the settlement deadline', async () => {
    let elapsed = 0;
    const observations = [];
    await assert.rejects(followSubmittedTask({
        id: 'owned', now: () => elapsed, confirmationMs: 3000,
        pause: async ms => { elapsed += ms; },
        async read(id) {
            const reconciling = elapsed < 2000 || elapsed >= 6000;
            return { task: { id, state: 'running', nativeState: reconciling ? 'success' : 'processing' },
                reconciling, settled: false };
        },
        onReceipt: task => observations.push(task),
    }), { code: 'BUILD_TASK_TERMINAL_UNCONFIRMED' });
    assert.equal(elapsed, 9000);
    assert.equal(observations.at(-1).nativeState, 'success');
});
const { readUiDiagnostics, readBuildReadiness } = require('../executor/core/execution/ui-diagnostics');

for (const idKey of ['id', 'taskId']) {
    const idOf = task => task && task[idKey];
    const old = { [idKey]: 'old' }, fresh = { [idKey]: 'new' };
    test(`${idKey}: a unique new task is required; neither old history nor a visible notice is a receipt`, async () => {
        let clock = 0, reads = 0, uiReads = 0;
        const page = { frames: () => [{ evaluate: async () => { uiReads++; return { statuses: ['Creator rejected the action; check native settings.'] }; } }] };
        const options = { before: [old], idOf, timeoutMs: 300, now: () => clock,
            pause: async ms => { clock += ms; }, timeoutMessage: 'missing', page };
        assert.equal(await waitForSubmittedTask({ ...options, read: async () => ++reads === 1 ? [old] : [old, fresh] }), fresh);
        assert.equal(uiReads, 0);
        await assert.rejects(waitForSubmittedTask({ ...options, read: async () => [old] }), error => {
            assert.equal(error.message, 'missing');
            assert.equal(error.details.submission.state, 'unknown');
            assert.deepEqual(error.details.submission.baselineTaskIds, ['old']);
            assert.deepEqual(error.details.submission.observedTaskIds, ['old']);
            assert.match(error.details.submission.ui.frames[0].statuses[0], /Creator rejected/);
            return true;
        });
        assert.equal(uiReads, 1);
    });
    test(`${idKey}: duplicate, malformed and joint tasks cannot satisfy submission`, async () => {
        for (const rows of [[old, fresh, fresh], [old, {}], null, [old, fresh, { [idKey]: 'other' }]]) {
            await assert.rejects(waitForSubmittedTask({ before: [old], idOf, read: async () => rows,
                page: { frames: () => [] }, pause: async () => assert.fail('invalid evidence must stop immediately') }),
            error => ['SUBMISSION_TASK_SET_INVALID', 'SUBMISSION_TASK_SET_AMBIGUOUS'].includes(error.code));
        }
    });
}

test('history retention stays with the host audit rather than imposing Creator 3 retention on Creator 2', async () => {
    const fresh = { taskId: 'new' };
    assert.equal(await waitForSubmittedTask({ before: [{ taskId: 'old' }], idOf: task => task.taskId,
        read: async () => [fresh] }), fresh);
});

test('a failed diagnostic capture cannot replace the original task read failure', async () => {
    const original = Object.assign(new Error('API disconnected'), { code: 'API_FAILURE' });
    await assert.rejects(waitForSubmittedTask({ before: [], idOf: task => task.id,
        read: async () => { throw original; }, page: { frames() { throw new Error('page closed'); } } }), error => {
        assert.equal(error, original);
        assert.equal(error.code, 'API_FAILURE');
        assert.equal(error.details.submission.state, 'unknown');
        assert.match(error.details.submission.ui.error.message, /page closed/);
        return true;
    });
});

test('visible status notices are captured and redacted without deciding readiness from their text', {
    skip: !process.env.CREATOR_TEST_BROWSER && 'Set CREATOR_TEST_BROWSER to run this browser fixture',
}, async t => {
    const { chromium } = require('playwright-core');
    const browser = await chromium.launch({ executablePath: process.env.CREATOR_TEST_BROWSER, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setContent('<input type="password" value="private-value"><p role="status">Creator rejected private-value</p>'
        + '<p role="status" hidden>hidden notice</p><button>Build</button>');
    const ui = await readUiDiagnostics(page);
    assert.deepEqual(ui.frames[0].statuses, ['Creator rejected <private-material>']);
    assert.equal((await readBuildReadiness(page, page.getByRole('button'))).ready, true);
});
