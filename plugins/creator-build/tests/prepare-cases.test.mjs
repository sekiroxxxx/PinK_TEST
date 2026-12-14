import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mock, test } from 'node:test';

const require = createRequire(import.meta.url);
const observation = require('../executor/core/execution/builder-observation.js');
mock.module(new URL('../executor/adapters/creator3/session.mjs', import.meta.url), {
    exports: {
        openBuilder: async () => ({}),
        readCreator3QueueWhenReady: async () => assert.fail('No live queue is needed for the mocked observation'),
    },
});
test('preparation preserves platform order and available choices without a default step', async t => {
    const desktop = { id: 'web-desktop', categoryId: 'native', cardLabel: 'Web 桌面端', status: 'read',
        editableFields: [{ id: 'name', key: 'name', control: 'text', constraints: {} }] };
    const mobile = { id: 'web-mobile', categoryId: 'native', cardLabel: 'Web 手机端', status: 'read',
        editableFields: [{ id: 'debug', key: 'debug', control: 'toggle' }] };
    const missing = { id: 'missing', status: 'unavailable', reason: 'no-registered-navigable-card' };
    const platformIds = [desktop.id, mobile.id, missing.id];
    const requested = [];
    t.mock.method(observation, 'observeBuilder', async input => {
        requested.push(input.platformIds);
        assert.equal(input.selections, undefined);
        return {
            status: 'partial', buildSubmitted: false, tasks: { unchanged: true, idle: true },
            restoration: { status: 'passed' },
            identity: { creatorVersion: '3.8.7', builderUiVersion: '1.1.56', builderWebVersion: '0.1.76' },
            platforms: [desktop, mobile, missing],
        };
    });
    const { prepareCases } = await import('../executor/index.mjs');
    const report = await prepareCases({}, { platformIds });
    assert.equal(report.status, 'partial');
    assert.equal(report.buildSubmitted, false);
    assert.deepEqual(report.platforms.map(row => row.id), platformIds);
    assert.deepEqual(report.cases.map(row => row.platform.platformId), [desktop.id, mobile.id]);
    assert.deepEqual(report.cases[0].steps, [{ purpose: 'name', target: 'selftest_web_desktop' }]);
    assert.deepEqual(report.cases[1].steps, []);
    assert.deepEqual(report.cases[1].editableFields, mobile.editableFields);
    assert.equal(report.identity.builderWebVersion, '0.1.76');
    assert.equal(report.cases[0].catalogIdentity, undefined);
    const all = await prepareCases({});
    assert.deepEqual(requested, [platformIds, []]);
    assert.deepEqual(all.cases, report.cases);
});

test('execution validates the target, prepared scope and empty draft before opening Creator', async () => {
    const { createCaseExecution } = await import('../executor/index.mjs');
    const target = { version: '3.8.7', projectPath: '/fixture/project' };
    const desktop = { platform: { categoryId: 'native', platformId: 'web-desktop' },
        steps: [{ purpose: 'name', target: 'qa_fixture' }] };
    const mobile = { ...desktop, platform: { ...desktop.platform, platformId: 'web-mobile' } };
    assert.throws(() => createCaseExecution({}), /BUILD_CASES_REQUIRED/);
    const execute = createCaseExecution({ cases: [desktop] }, { expectedTarget: target });
    await assert.rejects(execute({ version: '3.8.6', project: target.projectPath }), /BUILD_CASE_TARGET_CHANGED/);
    await assert.rejects(execute({ version: target.version, project: '/different-project' }), /BUILD_CASE_TARGET_CHANGED/);
    assert.throws(() => createCaseExecution({ cases: [mobile] },
        { preparedCases: [desktop] }), /BUILD_PLATFORM_OUTSIDE_PREPARATION: web-mobile/);
    assert.throws(() => createCaseExecution({ cases: [{ ...desktop, steps: [] }] }), /BUILD_STEPS_REQUIRED/);
    assert.equal(typeof createCaseExecution({ cases: [{ ...desktop, steps: [], useCurrentConfiguration: true }] }), 'function');
});

test('a saved case with legacy version metadata can enter a plan for the actual host', async () => {
    const { createCaseExecution } = await import('../executor/index.mjs');
    const { prepareBuildIntent } = require('../executor/core/planning/prepare-plan.js');
    const { bindCaseSteps } = require('../executor/core/planning/case-generation.js');
    const target = { version: '3.8.7', projectPath: '/fixture/project' };
    const actual = {
        adapter: 'creator3', os: 'darwin', creatorVersion: target.version, projectPath: target.projectPath,
        builderUiVersion: '1.1.56', builderWebVersion: '0.1.76',
    };
    const oldCatalog = { creatorVersion: '3.8.6', builderUiVersion: '1.1.55', builderWebVersion: '0.1.65' };
    const row = {
        platform: { categoryId: 'native', platformId: 'web-desktop' },
        steps: [{ purpose: 'name', target: 'qa_fixture' }],
        catalogIdentity: oldCatalog,
    };
    assert.equal(typeof createCaseExecution({
        identity: { ...oldCatalog, projectPath: '/former/project' }, cases: [row],
    }, { expectedTarget: target }), 'function');
    const plan = prepareBuildIntent(actual, [row], new Map([['web-desktop', { categoryId: 'native' }]]));
    assert.deepEqual(plan.cases[0].intent.steps, row.steps);
    assert.deepEqual(plan.identity, actual);
    const platform = row.platform;
    const missingField = bindCaseSteps(plan.cases[0], {
        platform, identity: actual, template: {}, form: { platform, status: 'read' },
        schemaFields: [], controls: [], safety: { draft: 'safe', tasks: 'idle' },
    });
    assert.equal(missingField.caseDefinition, undefined);
    assert.equal(missingField.diagnostics[0].reason, 'TARGET_UNSUPPORTED');
});
