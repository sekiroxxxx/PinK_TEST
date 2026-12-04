const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test('the OpenPaaS draft recommends an existing game and rejects a stale selection', async () => {
    const { fieldDefinitions, schemaFields } = require('../executor/core/configuration/case-fields');
    const { selectableFields } = require('../executor/core/configuration/live-case-observation');
    const { fieldResult } = require('../executor/core/configuration/case-credibility');
    const { definitionFor, preparePreview } = await import('../plugin/cases.mjs');
    const identity = { adapter: 'creator3', creatorVersion: '3.8.7' };
    const platform = { categoryId: 'game', platformId: 'openpaas' };
    const key = 'packages.openpaas.appid';
    const schema = { common: { properties: {} }, platformOptions: { plugins: [
        { pluginId: 'openpaas', optionsKey: 'packages.openpaas', builtin: true, views: [{}],
            properties: { appid: { type: 'string', hidden: true } } },
        { pluginId: 'wechatgame', optionsKey: 'packages.wechatgame', properties: { appid: { type: 'string' } } },
    ] } };
    assert.equal(schemaFields(identity, schema).find(field => field.key === 'packages.wechatgame.appid').unavailable, 'FIELD_PROTECTED');
    const template = fieldDefinitions(identity, schema);
    const binding = template[key].binding;
    const control = { binding, id: 'game', type: 'button', label: 'OpenPaaS 游戏 ID', visible: true, editable: true, value: '',
        choices: [{ value: '1234567890123456789', label: 'First', enabled: true },
            { value: '9876543210987654321', label: 'Current', enabled: true }] };
    const observation = { identity, platform, template, controls: [control], schemaFields: [{ binding, type: 'string' }] };
    const [first, second] = control.choices;
    const row = { platform, title: 'SUD', steps: [], editableFields: selectableFields(observation) };
    const definition = definitionFor(row, identity);
    assert.deepEqual(definition.parameters.properties[key].enum, [first.value]);
    assert.deepEqual(definition.defaults, {});
    control.value = second.value;
    assert.deepEqual(selectableFields(observation)[0].choices, [{ value: second.value, label: second.label }]);
    const request = { requestId: 'openpaas', chainId: 'build', title: 'SUD', definitions: [definition],
        collection: { pluginId: 'creator-build', chainId: 'build', cases: [{
            instanceId: 'sud', caseId: definition.id, caseRevision: definition.revision, parameters: { [key]: first.value },
        }] } };
    const plan = preparePreview(request, { platformIds: ['openpaas'] });
    assert.deepEqual(plan.members[0].selection.steps, [{ purpose: key, target: first.value }]);
    control.choices = [second];
    assert.equal(fieldResult(observation, template[key], key, { explicit: true, target: first.value,
        requiredChoices: [] }).reason, 'OPENPAAS_GAME_UNAVAILABLE');
});

test('Builder groups follow the schema owner and never change the platform selection or revision', async () => {
    const { definitionFor, preparePreview } = await import('../plugin/cases.mjs');
    const identity = { creatorVersion: '3.8.7', projectPath: '/fixture' };
    const platform = { categoryId: 'native', platformId: 'web-desktop' };
    const width = 'packages.web-desktop.resolution.designWidth';
    const editableFields = [
        { id: width, scope: 'platform', label: '设计宽度', control: 'number' },
        { id: 'md5', scope: 'common', label: 'MD5 缓存', control: 'toggle' },
        { id: 'name', scope: 'common', label: '游戏名称', control: 'text' },
    ];
    const row = { platform, title: 'Web 桌面端', editableFields, steps: [] };
    const definition = definitionFor(row, identity);
    assert.deepEqual(definition.fieldGroups, [
        { title: '公共配置', fieldIds: ['md5', 'name'] },
        { title: '平台专属配置', fieldIds: [width] },
    ]);
    assert.ok(definition.parameters.properties.useCurrentConfiguration);
    assert.deepEqual(definition.defaults, {});
    const legacy = definitionFor({ ...row, editableFields: editableFields.map(({ scope, ...field }) => field) }, identity);
    assert.equal(legacy.fieldGroups, undefined);
    assert.equal(legacy.revision, definition.revision);
    const parameters = { md5: false, [width]: 960 };
    const request = { requestId: 'grouped', chainId: 'build', title: row.title, collection: {
        pluginId: 'creator-build', chainId: 'build', cases: [{ instanceId: 'web', caseId: definition.id,
            caseRevision: definition.revision, parameters }],
    } };
    for (const snapshot of [definition, legacy]) {
        const plan = preparePreview({ ...request, definitions: [snapshot] }, { platformIds: ['web-desktop'] });
        assert.equal(plan.preview.canStart, true);
        assert.equal(plan.preview.plannedSubmissions, 1);
        assert.deepEqual(plan.members[0].selection.steps, [{ purpose: 'md5', target: false }, { purpose: width, target: 960 }]);
    }
});

test('a saved dynamic definition accepts boolean false after reopening and binds results to its member', async t => {
    const { createPlugin } = await import('../plugin/index.mjs');
    const { preparePreview } = await import('../plugin/cases.mjs');
    const { newTask, applyReport } = await import('../plugin/results.mjs');
    const dir = await mkdtemp(join(tmpdir(), 'creator-workbench-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const target = { creatorPath: dir, projectPath: dir, version: '3.8.7', launchMode: 'direct', platformIds: ['web-desktop'] };
    const platform = { categoryId: 'native', platformId: 'web-desktop' };
    const acquired = [];
    const identity = { creatorVersion: '3.8.7', projectPath: dir };
    const plugin = createPlugin({ outputDirectory: dir }, {
        sessions: { async acquire(value) { acquired.push(value); return { status: () => ({ actualVersion: '3.8.7' }) }; },
            async release() { return { actualVersion: '3.8.7', projectPath: dir, state: 'disconnected', processState: 'running' }; },
            async shutdown() {} },
        prepare: async () => ({ identity, status: 'passed', platforms: [{ id: 'web-desktop', status: 'read' }],
            cases: [{ title: 'Web 桌面端', platform,
                editableFields: [{ id: 'md5', control: 'toggle', label: 'MD5 缓存' }, { id: 'name', control: 'text', label: '游戏名称' }],
                steps: [{ purpose: 'name', target: 'selftest' }] }] }),
    });
    const prepared = await plugin.prepareCases({ chainId: 'build', target });
    assert.equal(prepared.status, 'ready');
    assert.equal(prepared.actualTarget.state, 'disconnected');
    const definitions = JSON.parse(JSON.stringify(prepared.definitions));
    const [definition] = definitions;
    assert.deepEqual(definition.defaults, { name: 'selftest' });
    const member = { instanceId: 'qa-web', caseId: definition.id, caseRevision: definition.revision, parameters: { md5: false } };
    const request = { requestId: 'req', title: 'MD5 关闭', chainId: 'build', target, definitions, collection: {
        id: 'set', title: '用例', pluginId: 'creator-build', chainId: 'build', revision: '1', cases: [member],
    } };
    const preview = await plugin.preview(request);
    assert.equal(preview.canStart, true);
    assert.equal(preview.plannedSubmissions, 1);
    assert.equal(acquired.length, 1);
    const plan = preparePreview(request, target);
    assert.deepEqual(plan.members[0].selection.steps, [{ purpose: 'md5', target: false }]);
    const task = newTask(plan, '0.1.0');
    const report = { identity, status: 'passed', buildSubmitted: true, tasks: { idle: true },
        execution: { cases: [{ platform, outcome: 'passed', task: { id: 'native-1', state: 'success', parameters: { md5Cache: false } },
            configuration: { saved: { md5Cache: false } }, artifactCheck: { status: 'passed', size: 120 } }] } };
    applyReport(task, plan, report);
    assert.equal(task.outcome, 'passed');
    assert.equal(task.items[0].instanceId, member.instanceId);
    assert.equal(task.items[0].nativeTasks[0].id, 'native-1');
    assert.equal(task.items[0].checks.find(row => row.id === 'md5.native-parameter').actual, false);
    assert.equal(task.items[0].checks.find(row => row.id === 'artifact.index-html').status, 'passed');
    delete report.execution.cases[0].task.parameters.md5Cache;
    const missing = newTask(plan, '0.1.0');
    applyReport(missing, plan, report);
    assert.equal(missing.items[0].checks.find(row => row.id === 'md5.native-parameter').status, 'unknown');
    assert.notEqual(missing.outcome, 'passed');
    for (const params of [{}, { useCurrentConfiguration: true, md5: false }, { md5: 'false' }]) {
        member.parameters = params;
        assert.equal((await plugin.preview(request)).canStart, false);
    }
    member.parameters = { useCurrentConfiguration: true };
    assert.equal((await plugin.preview(request)).canStart, true);
    member.caseRevision = 'different';
    assert.equal((await plugin.preview(request)).canStart, false);
    await plugin.shutdown();
});

test('a blocked start consumes its preview and remains readable after the plugin restarts', async t => {
    const { createPlugin } = await import('../plugin/index.mjs');
    const { definitionFor } = await import('../plugin/cases.mjs');
    const dir = await mkdtemp(join(tmpdir(), 'creator-workbench-archive-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const platform = { categoryId: 'native', platformId: 'web-desktop' };
    const definition = definitionFor({ platform, title: 'Web 桌面端', editableFields: [], steps: [] },
        { creatorVersion: '3.8.7', projectPath: dir });
    const context = { outputDirectory: dir };
    let acquisitions = 0;
    const plugin = createPlugin(context, { sessions: {
        async acquire() { acquisitions++; throw Object.assign(new Error('现有 Dashboard 未释放'), { outcome: 'blocked' }); },
        async release() {}, async shutdown() {},
    } });
    const preview = await plugin.preview({ requestId: 'blocked', title: '沿用当前配置', chainId: 'build',
        definitions: [definition], target: { version: '3.8.7', projectPath: dir, creatorPath: dir,
            launchMode: 'direct', platformIds: ['web-desktop'] }, collection: {
            id: 'set', title: '原配置', pluginId: 'creator-build', chainId: 'build', revision: '1', cases: [
                { instanceId: 'web', caseId: definition.id, caseRevision: definition.revision, parameters: { useCurrentConfiguration: true } },
            ],
        } });
    const task = await plugin.start(preview.id);
    await assert.rejects(plugin.start(preview.id), /预览/);
    await plugin.shutdown();
    const reopened = createPlugin(context);
    const [summary] = await reopened.list();
    assert.equal(acquisitions, 1);
    assert.equal(summary.outcome, 'blocked');
    assert.equal(summary.id, task.id);
    const archived = await reopened.detail(task.id);
    assert.equal(archived.record.request.definitions[0].revision, definition.revision);
    assert.equal(archived.task.items[0].reason, '现有 Dashboard 未释放');
    assert.deepEqual(archived.task.items[0].nativeTasks, []);
    await writeFile(join(dir, task.id, 'task.json'), JSON.stringify(task));
    assert.equal((await reopened.list())[0].outcome, 'blocked');
    await reopened.stop(task.id);
    await reopened.shutdown();
});
