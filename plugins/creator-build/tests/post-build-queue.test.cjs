'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runFrozenPlan } = require('../executor/core/execution/run-frozen-plan');
const { prepareBuildIntent } = require('../executor/core/planning/prepare-plan');

const identity = {
    adapter: 'creator3', creatorVersion: '3.8.7', builderUiVersion: '1.1.56',
    builderWebVersion: '0.1.76', os: 'darwin', projectPath: '/fixture/project',
};
const platforms = ['web-desktop', 'web-mobile'].map(platformId => ({ categoryId: 'native', platformId }));
const plan = prepareBuildIntent(identity, platforms.map(platform => ({
    platform, steps: [{ purpose: 'name', target: 'qa_queue_audit' }],
})), new Map(platforms.map(({ platformId, categoryId }) => [platformId, { categoryId }])));
const timeout = () => Object.assign(new Error('等待超时'), { stage: 'builder-queue-read' });

async function runWithQueueReads(faults, resultForTask) {
    const reads = [];
    const dispatched = [];
    const execution = await runFrozenPlan(plan, {
        approval: { identity, digest: plan.digest },
        runId: 'post-build-queue-test',
        host: {
            async readTaskState() {
                const index = reads.length;
                reads.push(dispatched.slice());
                const fault = faults[index];
                if (fault instanceof Error) throw fault;
                return { idle: true, taskIds: fault || dispatched.slice() };
            },
            async build({ testCase }) {
                const id = testCase.platform.platformId;
                dispatched.push(id);
                if (resultForTask) return resultForTask(testCase);
                return {
                    outcome: 'passed',
                    submission: { status: 'submitted', receipt: { id } },
                    task: { id, builderPlatform: id, state: 'success' },
                };
            },
        },
    });
    return { execution, reads, dispatched };
}

test('a one-time post-build queue timeout can recover and admit the next platform', async () => {
    const { execution, reads, dispatched } = await runWithQueueReads([null, timeout()]);
    assert.equal(execution.status, 'finished');
    assert.deepEqual(execution.cases.map(row => row.outcome), ['passed', 'passed']);
    assert.deepEqual(dispatched, ['web-desktop', 'web-mobile']);
    assert.deepEqual(reads.slice(0, 3), [[], ['web-desktop'], ['web-desktop']]);
});

test('two queue timeouts retain the settled task and halt dispatch', async () => {
    const { execution, reads, dispatched } = await runWithQueueReads([null, timeout(), timeout()]);
    assert.equal(execution.reason, 'RUN_TASK_STATE_UNVERIFIED');
    assert.deepEqual(execution.cases.map(row => row.outcome), ['passed', 'not-run']);
    assert.equal(execution.cases[0].task.state, 'success');
    assert.deepEqual(dispatched, ['web-desktop']);
    assert.equal(reads.length, 3);
});

test('a queue recovery showing an unrelated task still blocks dispatch', async () => {
    const { execution, dispatched } = await runWithQueueReads([null, timeout(), ['web-desktop', 'foreign']]);
    assert.equal(execution.reason, 'RUN_SUBMISSION_UNKNOWN');
    assert.equal(execution.cases[0].outcome, 'unknown');
    assert.deepEqual(dispatched, ['web-desktop']);
});

test('a task without a settled result does not qualify for post-build recovery', async () => {
    const { execution, reads, dispatched } = await runWithQueueReads([null, timeout()], ({ platform }) => ({
        outcome: 'unknown',
        submission: { status: 'submitted', receipt: { id: platform.platformId } },
        task: { id: platform.platformId, builderPlatform: platform.platformId, state: 'running' },
    }));
    assert.equal(execution.reason, 'RUN_TASK_STATE_UNVERIFIED');
    assert.equal(execution.cases[0].outcome, 'unknown');
    assert.deepEqual(dispatched, ['web-desktop']);
    assert.equal(reads.length, 2);
});
