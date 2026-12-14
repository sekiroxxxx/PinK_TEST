'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { errors } = require('playwright-core');
const { prepareAutomaticVersion } = require('../executor/core/planning/automatic-version');

const expectedTarget = { version: '3.8.7', projectPath: '/qa-project' };
const platform = { categoryId: 'native', platformId: 'openpaas' };
const prepared = { platform, title: 'SUD', steps: [{ purpose: 'name', target: 'suggested-name' }] };
const identity = { creatorVersion: expectedTarget.version, projectPath: expectedTarget.projectPath };
const makeReport = () => ({
    identity,
    status: 'partial', buildSubmitted: false, tasks: { idle: true, unchanged: true }, restoration: { status: 'passed' },
    registeredPlatformIds: ['openpaas', 'android', 'harmonyos-next', 'windows'],
    categories: [{ id: 'native', status: 'read' }],
    catalog: { platforms: [{ id: 'harmonyos-next', categoryId: 'native', titleZh: '鸿蒙 NEXT' }] },
    platforms: [
        { id: 'openpaas', categoryId: 'native', status: 'read', cardLabel: 'SUD' },
        { id: 'android', categoryId: 'native', status: 'failed', reason: '表单不可读' },
        { id: 'harmonyos-next', status: 'unavailable', reason: 'no-registered-navigable-card' },
        { id: 'windows', status: 'unavailable', reason: 'platform-hidden-on-os' },
        { id: 'catalog-only', status: 'unavailable', reason: 'platform-not-registered' },
    ],
    cases: [prepared],
});

test('automatic preparation accounts for every registered platform and uses current configuration', () => {
    const calls = [];
    const execute = async () => {};
    const report = makeReport();
    report.categories.push({ id: 'application', status: 'failed', reason: '分类导航失败' });
    const plan = prepareAutomaticVersion(report, { targetItemId: 'v1', expectedTarget,
        makeExecution(input, options) {
            calls.push({ input, options });
            return execute;
        },
    });
    assert.equal(plan.targetItemId, 'v1');
    assert.equal(plan.discovery.status, 'complete');
    assert.equal(plan.holdReason, undefined);
    assert.deepEqual(plan.discovery.platforms, [
        { platformId: 'openpaas', title: 'SUD', categoryId: 'native', readiness: 'ready' },
        { platformId: 'android', title: 'android', categoryId: 'native', readiness: 'blocked', reason: '表单不可读' },
        { platformId: 'harmonyos-next', title: '鸿蒙 NEXT', categoryId: 'native', readiness: 'blocked', reason: 'no-registered-navigable-card' },
        { platformId: 'windows', title: 'windows', readiness: 'not-applicable', reason: 'platform-hidden-on-os' },
    ]);
    const selection = { platform, steps: [], useCurrentConfiguration: true };
    assert.deepEqual(plan.groups, [{ platformId: 'openpaas', title: 'SUD', selection, execute }]);
    assert.deepEqual(calls, [{ input: { identity, cases: [selection] }, options: { preparedCases: [prepared], expectedTarget } }]);
});

test('an interrupted inventory retains uninspected platforms and withholds work when the queue is uncertain', () => {
    const report = makeReport();
    report.platforms = report.platforms.slice(0, 1);
    const options = { targetItemId: 'v2', expectedTarget, makeExecution: () => async () => {} };
    const partial = prepareAutomaticVersion(report, options);
    assert.equal(partial.discovery.status, 'interrupted');
    assert.deepEqual(partial.discovery.platforms.map(row => row.readiness), ['ready', 'skipped', 'skipped', 'skipped']);
    assert.equal(partial.groups.length, 1);
    assert.equal(partial.holdReason, undefined);

    report.tasks = { idle: true, unchanged: false };
    const unsafe = prepareAutomaticVersion(report, options);
    assert.equal(unsafe.discovery.status, 'interrupted');
    assert.match(unsafe.holdReason, /任务状态待确认/);
    assert.deepEqual(unsafe.groups, []);
    assert.ok(unsafe.discovery.platforms.every(row => row.readiness === 'skipped' && row.reason));
});

test('automatic version preparation returns before opening Builder after stop or target mismatch', async () => {
    const { prepareVersionBuild } = await import('../executor/index.mjs');
    const session = { version: expectedTarget.version, project: expectedTarget.projectPath, status: () => ({ state: 'connected' }) };
    Object.defineProperty(session, 'page', { get: () => assert.fail('Builder must not be opened') });
    const abort = new AbortController();
    abort.abort();
    const stopped = await prepareVersionBuild(session, { targetItemId: 'v1', expectedTarget, signal: abort.signal });
    assert.equal(stopped.discovery.reason, 'RUN_STOP_REQUESTED');
    assert.deepEqual(stopped.groups, []);
    assert.equal(stopped.holdReason, undefined);
    const mismatch = await prepareVersionBuild(session, { targetItemId: 'v1',
        expectedTarget: { ...expectedTarget, projectPath: '/different-project' } });
    assert.equal(mismatch.holdReason, 'BUILD_CASE_TARGET_CHANGED');
    assert.deepEqual(mismatch.groups, []);
});

test('a known Builder service failure keeps its diagnosis while the session remains connected', async () => {
    const { prepareVersionBuild } = await import('../executor/index.mjs');
    const session = { version: expectedTarget.version, project: expectedTarget.projectPath,
        status: () => ({ state: 'connected' }), browser: {},
        page: { async evaluate(fn) {
            if (String(fn).includes('query-tasks-info')) return { queue: {}, free: true };
            throw new Error('Builder 服务打开失败');
        } },
    };
    const result = await prepareVersionBuild(session, { targetItemId: 'v1', expectedTarget });
    assert.equal(result.discovery.status, 'interrupted');
    assert.equal(result.discovery.reason, 'Builder 服务打开失败');
    assert.equal(result.holdReason, undefined);
    assert.deepEqual(result.groups, []);
});

for (const idle of [true, false]) {
    test('a Builder startup failure only releases later versions after confirming idle=' + idle, async () => {
        const { createCaseExecution } = await import('../executor/index.mjs');
        const { executeVersions } = await import('../plugin/version-execution.mjs');
        const { WorkbenchSession } = await import('../plugin/session.mjs');
        const { newTask } = await import('../plugin/results.mjs');
        const events = [];
        const sessions = new WorkbenchSession({ async direct(input) {
            const { versionItemId: id, projectPath, version } = input;
            events.push('open-' + id);
            let state = 'connected';
            const status = () => ({ state, projectPath, actualVersion: version });
            return {
                version, project: projectPath, status, browser: {},
                page: { async evaluate(fn) {
                    if (String(fn).includes('query-tasks-info')) return { free: idle, queue: {} };
                    throw new Error('BUILDER_SURFACE_NOT_READY');
                } },
                async connect() { state = 'connected'; return this; },
                async disconnect() { state = 'disconnected'; return status(); },
                async close() { state = 'closed'; events.push('close-' + id); return status(); },
            };
        } });
        const selection = { platform, steps: [], useCurrentConfiguration: true };
        const targets = ['A', 'B'].map(targetItemId => {
            const target = { launchMode: 'direct', version: '3.8.7', projectPath: '/' + targetItemId };
            const member = { member: { instanceId: targetItemId }, definition: { title: 'SUD' }, selection, targetItemId, groupId: targetItemId };
            const group = { groupId: targetItemId, title: 'SUD', targetItemId, members: [member], selection,
                execute: createCaseExecution({ cases: [selection] }, { expectedTarget: target }) };
            return { target, targetItemId, members: [member], groups: [group] };
        });
        const plan = { request: { collection: {} }, preview: {}, targets,
            members: targets.flatMap(row => row.members), groups: targets.flatMap(row => row.groups) };
        const task = newTask(plan, '1');
        await executeVersions({ task, abort: new AbortController() }, plan, sessions, [], () => {});
        assert.deepEqual(events, idle ? ['open-A', 'open-B', 'close-A', 'close-B'] : ['open-A']);
        assert.deepEqual(task.groups.map(row => row.status), idle ? ['blocked', 'blocked'] : ['unknown', 'skipped']);
        assert.equal(task.outcome, idle ? 'blocked' : 'unknown');
        assert.equal(Boolean(sessions.uncertain), !idle);
    });
}

function coldBuilder(abort) {
    const events = [];
    let assetsReady = false;
    let opened = false;
    const locator = (visible) => ({
        filter() { return this; },
        first() { return this; },
        async waitFor() { if (!visible) throw new errors.TimeoutError(); },
    });
    const panelRoot = { locator: () => locator(true), async evaluate() {
        return { modulePath: '/fixture/creator.js', creatorVersion: '3.8.7', builderUiVersion: 'fixture' };
    } };
    const panel = { url: () => 'file:///Creator.app/windows/sub.html', mainFrame: () => panelRoot, setDefaultTimeout() {} };
    const editor = {
        url: () => 'file:///Creator.app/windows/main.html',
        mainFrame: () => ({ locator: () => locator(false) }),
        async evaluate(fn) {
            const source = fn.toString();
            if (source.includes('query-builder-web')) return { url: 'https://fixture.invalid/builder', version: 'fixture' };
            if (source.includes('query-ready')) {
                if (assetsReady) {
                    events.push('project-ready');
                    return true;
                }
                events.push('project-loading');
                assetsReady = true;
                abort?.abort();
                return false;
            }
            if (source.includes('Panel.open')) {
                assert.equal(assetsReady, true);
                events.push('open-builder');
                opened = true;
                return;
            }
            assert.fail('Unexpected editor request');
        },
    };
    const session = { version: '3.8.7', project: expectedTarget.projectPath,
        status: () => ({ state: 'connected' }), page: editor,
        browser: { contexts: () => [{ pages: () => opened ? [editor, panel] : [editor] }] },
    };
    return { session, events };
}

test('manual, automatic and saved cases share the same cold Builder startup gate', async () => {
    const { prepareCases, prepareVersionBuild, createCaseExecution } = await import('../executor/index.mjs');
    const manual = coldBuilder();
    const automatic = coldBuilder();
    const saved = coldBuilder();
    await prepareCases(manual.session, { platformId: 'web-desktop' });
    await prepareVersionBuild(automatic.session, { targetItemId: 'v1', expectedTarget });
    await createCaseExecution({ cases: [{ platform, steps: [], useCurrentConfiguration: true }] })(saved.session);
    for (const { events } of [manual, automatic, saved]) {
        assert.deepEqual(events, ['project-loading', 'project-ready', 'open-builder']);
    }
});

test('stop while waiting for project readiness leaves Builder unopened', async () => {
    const { openBuilder } = await import('../executor/adapters/creator3/session.mjs');
    const abort = new AbortController();
    const { session, events } = coldBuilder(abort);
    await assert.rejects(openBuilder(session, { signal: abort.signal }), /RUN_STOP_REQUESTED/);
    assert.deepEqual(events, ['project-loading']);
});

test('an interrupted form with unverified ownership must hold dispatch even when the queue was unchanged', () => {
    const report = { ...makeReport(), status: 'failed', error: 'BUILDER_FORM_STATE_UNSAFE',
        holdReason: 'BUILDER_FORM_STATE_UNSAFE' };
    const result = prepareAutomaticVersion(report, { targetItemId: 'v1', expectedTarget });
    assert.equal(result.holdReason, report.error);
    assert.equal(result.discovery.status, 'interrupted');
    assert.deepEqual(result.groups, []);
});
