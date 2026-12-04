'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { selectableFields } = require('../executor/core/configuration/live-case-observation');
const { bindCaseSteps } = require('../executor/core/planning/case-generation');
const { applyObservedCase } = require('../executor/core/configuration/apply-observed-case');

const identity = { adapter: 'creator3', creatorVersion: '3.8.7', os: 'darwin', projectPath: '/fixture',
    builderUiVersion: '1.1.56', builderWebVersion: '0.1.76' };
const platform = { categoryId: 'game', platformId: 'wechatgame' };
const compression = { key: 'mainBundleCompressionType', schemaOwner: 'common' };
const remote = { key: 'mainBundleIsRemote', schemaOwner: 'common' };
const values = ['none', 'merge_dep', 'merge_all_json', 'zip', 'subpackage'];
const choices = values.map(value => ({ value, enabled: true, label: value }));

function observation() {
    return { identity, platform, safety: { draft: 'safe', tasks: 'idle' }, form: { platform, status: 'read' },
        template: { compression: { binding: compression, key: compression.key, type: 'string', control: 'menu',
            property: { enum: values, enumDescriptions: values } },
            remote: { binding: remote, key: remote.key, type: 'boolean', control: 'toggle' } },
        schemaFields: [{ binding: compression, type: 'string', values }, { binding: remote, type: 'boolean' }],
        controls: [{ binding: compression, id: 'mode', type: 'button', visible: true, editable: true, value: 'merge_dep',
            choices: structuredClone(choices), menuClosed: true, valueAfterMenu: 'merge_dep' },
        { binding: remote, id: 'remote', type: 'checkbox', visible: true, editable: true, value: false }] };
}

test('observed compression modes use the same linkage across platforms while default suggestions remain ordinary', () => {
    const form = observation();
    const menu = () => selectableFields(form).find(f => f.id === 'compression');
    assert.deepEqual(menu().choices.map(c => c.value), values);
    assert.equal(menu().suggestedValue, 'merge_all_json');
    form.controls[0].choices.find(c => c.value === 'zip').enabled = false;
    assert.ok(!menu().choices.some(c => c.value === 'zip'));
    form.platform = { categoryId: 'game', platformId: 'other' };
    assert.ok(menu().choices.some(c => c.value === 'subpackage'));
    delete form.template.remote;
    assert.ok(!menu().choices.some(c => c.value === 'subpackage'));
});

test('saved WeChat choices and preview follow the same native linkage; only the compression control is written', async () => {
    const { definitionFor, preparePreview } = await import('../plugin/cases.mjs');
    const form = observation();
    const definition = definitionFor({ platform, title: '微信小游戏', editableFields: selectableFields(form), steps: [] }, identity);
    function preview(parameters) {
        return preparePreview({ requestId: 'test', chainId: 'build', title: '微信',
            definitions: [definition], collection: { pluginId: 'creator-build', chainId: 'build', cases: [{
                instanceId: 'wx', caseId: definition.id, caseRevision: definition.revision, parameters,
            }] } }, { platformIds: ['wechatgame'] }).preview;
    }
    for (const [mode, linked] of [['zip', true], ['subpackage', false]]) {
        assert.equal(preview({ compression: mode, remote: linked }).plannedSubmissions, 1);
        assert.equal(preview({ compression: mode, remote: !linked }).canStart, false);
        const bind = value => bindCaseSteps({ platform, intent: { steps: [
            { purpose: 'compression', target: mode }, { purpose: 'remote', target: value },
        ] } }, form);
        assert.equal(bind(!linked).diagnostics[0].reason, 'REMOTE_LOCK_CONFLICT');
        const { caseDefinition } = bind(linked);
        assert.deepEqual(caseDefinition.operations.map(o => o.purpose), ['compression']);
        assert.equal(caseDefinition.requirements[0].value, linked);
    }
});

test('a pre-submission failure can restore an originally independent switch after leaving Zip', async () => {
    const form = observation();
    const { caseDefinition } = bindCaseSteps({ platform, intent: { steps: [{ purpose: 'compression', target: 'zip' }] } }, form);
    let mode = 'merge_dep', isRemote = false, restore;
    const writes = [];
    const frame = {
        locator: selector => ({ filter: () => ({ count: async () => 1, isVisible: async () => true,
            isEnabled: async () => selector.includes('mode') || mode !== 'zip',
            innerText: async () => mode, isChecked: async () => isRemote, click: async () => {},
            setChecked: async value => { isRemote = value; writes.push(value); } }) }),
        getByRole: (_role, { name }) => ({ click: async () => {
            mode = name; if (name === 'zip') isRemote = true; writes.push(name);
        } }),
    };
    const result = await applyObservedCase({ testCase: caseDefinition, identity, template: form.template, frame,
        ownsForm: async () => true, waitFor: async read => assert.equal(await read(), true),
        api: async method => method === 'saved-fields' ? { [compression.key]: mode, [remote.key]: isRemote } : true,
        onRecovery: fn => { restore = fn; } });
    assert.equal(result.saved[remote.key], true);
    assert.deepEqual(writes, ['zip']);
    assert.equal((await restore()).status, 'passed');
    assert.deepEqual(writes, ['zip', 'merge_dep', false]);
});
