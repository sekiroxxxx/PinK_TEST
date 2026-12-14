'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const { bindCaseSteps } = require('../executor/core/planning/case-generation');
const { applyObservedCase } = require('../executor/core/configuration/apply-observed-case');
const { readFieldValue } = require('../executor/core/configuration/case-fields');
const { createBuildSession } = require('../executor/adapters/creator3/frozen-build');
const { createBuildSession: createCreator2BuildSession } = require('../executor/adapters/creator2/frozen-build');
const { checkBuildArtifact, checkWebEntryPoint } = require('../executor/core/evidence/build-output-path');
const { buildPlan } = require('../executor/core/execution/builder-ui');
const { observeBuilder } = require('../executor/core/execution/builder-observation');
const frozenRunner = require('../executor/core/execution/run-frozen-plan');

test('an unavailable rule blocks the draft while an explicit ordinary build can remain empty', () => {
    const platform = { categoryId: 'native', platformId: 'web-desktop' };
    const observed = { platform, template: {} };
    const base = { platform, operations: [], retained: [], requirements: [] };
    const unavailable = bindCaseSteps({
        ...base, intent: { steps: [{ purpose: 'compression', rule: 'different-compression' }] },
    }, observed);
    assert.equal(unavailable.caseDefinition, undefined);
    assert.deepEqual(unavailable.diagnostics, [{
        platform, stage: 'binding', status: 'blocked', purpose: 'compression',
        key: undefined, reason: 'FIELD_SCHEMA_UNAVAILABLE',
    }]);
    const ordinary = bindCaseSteps({ ...base, intent: { steps: [] } }, observed);
    assert.deepEqual(ordinary.caseDefinition.operations, []);
    assert.deepEqual(ordinary.diagnostics, []);
});

test('a build with an unverified selected field is not a full pass', async t => {
    const row = { outcome: 'passed', configuration: { retained: [{ purpose: 'compression', reason: 'FIELD_SCHEMA_UNAVAILABLE' }] } };
    t.mock.method(frozenRunner, 'runFrozenPlan', async () => ({ status: 'finished', cases: [row] }));
    const result = await buildPlan(null, { configuration: {} }, null, null);
    assert.equal(result.status, 'partial');
    assert.equal(result.execution.cases[0].configuration.retained[0].purpose, 'compression');
});

test('a selected MD5 value is verified without a temporary toggle', async () => {
    const platform = { categoryId: 'native', platformId: 'web-desktop' };
    const identity = { adapter: 'creator3', os: 'darwin', projectPath: '/fixture/project',
        builderUiVersion: '1.1.56', builderWebVersion: '0.1.76' };
    const binding = { key: 'md5Cache', schemaOwner: 'common' };
    const template = { md5: { type: 'boolean', control: 'toggle', binding } };
    const clicks = [];
    let current = true;
    const control = { count: async () => 1, isVisible: async () => true, isEnabled: async () => true,
        isChecked: async () => current, async setChecked(value) { clicks.push(value); current = value; } };

    for (const target of [true, false]) {
        const observed = { identity, platform, template, form: { platform, status: 'read' },
            safety: { draft: 'safe', tasks: 'idle' }, schemaFields: [{ binding, type: 'boolean' }],
            controls: [{ binding, id: 'md5-cache', type: 'checkbox', visible: true, editable: true, value: current }] };
        const { caseDefinition, diagnostics } = bindCaseSteps({ platform, intent: { steps: [{ purpose: 'md5', target }] } }, observed);
        assert.deepEqual(diagnostics, []);
        const result = await applyObservedCase({ testCase: caseDefinition, identity, template,
            frame: { locator: () => ({ filter: () => control }) }, ownsForm: async () => true,
            waitFor: async read => assert.equal(await read(), true),
            api: async method => method === 'saved-fields' ? { md5Cache: current } : true });
        const writes = target ? [] : [false];
        assert.deepEqual(clicks, writes);
        assert.deepEqual(result.operations, [{ key: 'md5Cache', before: true, target, steps: writes }]);
        assert.deepEqual(result.saved, { md5Cache: target });
    }
});

test('a saved-value failure preserves the confirmed control value and can restore the field', async () => {
    const platform = { categoryId: 'native', platformId: 'web-desktop' };
    let checked = true;
    const locator = { count: async () => 1, isVisible: async () => true, isEnabled: async () => true,
        isChecked: async () => checked, async setChecked(next) { checked = next; } };
    const testCase = { platform, requirements: [], operations: [{
        purpose: 'md5', binding: { key: 'md5Cache', controlId: 'md5' }, before: true, target: false,
    }] };
    let failure;
    await assert.rejects(applyObservedCase({
        testCase, identity: { adapter: 'creator3' }, template: { md5: { type: 'boolean', control: 'toggle' } },
        frame: { locator: () => ({ filter: () => locator }) }, ownsForm: async () => true,
        api: async method => method === 'saved-fields' ? { md5Cache: true } : true,
        waitFor: async condition => { if (!await condition()) throw new Error('SAVE_NOT_SETTLED'); },
        onRecovery() {},
    }), error => { failure = error; return error.message === 'SAVE_NOT_SETTLED'; });
    assert.equal(failure.configuration.controls.md5Cache, false);
    assert.deepEqual(failure.configuration.fieldIssues, [
        { field: 'md5Cache', stage: 'saved', expected: false, actual: true, reason: 'SAVE_NOT_SETTLED' },
    ]);
    assert.equal(failure.configurationRestoration.status, 'passed');
    assert.equal(checked, true);
});

test('a blocked OpenPaaS build restores a timeout that started in the legacy string format', async () => {
    const key = 'packages.openpaas.networkTimeout.Websocket';
    const timeoutFields = ['XMLHttpRequest', 'Websocket', 'uploadFile', 'downloadFile'];
    const legacy = '6000';
    const defaults = Object.fromEntries(timeoutFields.map(field => [field, legacy]));
    const options = { networkTimeout: legacy };
    const preferences = { packages: { openpaas: options, another: { networkTimeout: legacy } } };
    for (const field of timeoutFields) assert.equal(readFieldValue(preferences, 'packages.openpaas.networkTimeout.' + field), legacy);
    assert.equal(readFieldValue(preferences, 'packages.openpaas.networkTimeout.unsupported'), undefined);
    assert.equal(readFieldValue(preferences, 'packages.another.networkTimeout.Websocket'), undefined);
    let displayed = legacy;
    const locator = { filter() { return this; }, count: async () => 1, isVisible: async () => true,
        isEnabled: async () => true, inputValue: async () => displayed,
        async fill(value) { displayed = value; },
        async press() {
            // Builder saves an object when a child of a legacy timeout is edited.
            const saved = typeof options.networkTimeout === 'string' ? defaults : options.networkTimeout;
            options.networkTimeout = { ...saved, Websocket: displayed };
        },
    };
    let restore;
    const result = await applyObservedCase({
        identity: { adapter: 'creator3' }, template: { [key]: { control: 'text', type: 'string', property: {} } },
        testCase: { platform: { categoryId: 'game', platformId: 'openpaas' }, requirements: [],
            operations: [{ purpose: key, binding: { key, controlId: 'timeout' }, before: legacy, target: '7000' }] },
        frame: { locator: () => locator }, ownsForm: async () => true,
        api: async method => method === 'saved-fields' ? { [key]: readFieldValue(preferences, key) } : true,
        waitFor: async condition => assert.equal(await condition(), true),
        onRecovery: recover => { restore = recover; },
    });
    assert.deepEqual(result.saved, { [key]: '7000' });
    assert.deepEqual(await restore(), { status: 'passed' });
    assert.equal(displayed, legacy);
    assert.deepEqual(options.networkTimeout, defaults);
});

test('a legacy OpenPaaS timeout reads consistently before submission and from the native package snapshot', async t => {
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'creator-sud-timeout-')));
    t.after(() => rmSync(project, { recursive: true, force: true }));
    const key = 'packages.openpaas.networkTimeout.Websocket';
    const id = 'test-task';
    const settings = { buildMode: 'normal', buildPath: 'project://build', outputName: 'sud',
        packages: { openpaas: { networkTimeout: '6000' } } };
    const build = createBuildSession(project, { preferences: { get: async () => settings } });
    const prepared = await build.prepare({ platform: { platformId: 'openpaas' },
        operations: [{ binding: { key }, target: '6000' }] }, ['openpaas']);
    const profile = join(project, 'profiles/v2/packages');
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, 'openpaas.json'), JSON.stringify({ builder: {
        taskOptionsMap: { [id]: { networkTimeout: '6000' } },
    } }));
    const native = { id, type: 'build', stage: 'build', state: 'success',
        options: { buildPath: settings.buildPath, outputName: settings.outputName, platform: 'openpaas' } };
    const receipt = build.receipt(native, { state: 'success' }, prepared);
    assert.deepEqual(receipt.parameters, { [key]: '6000' });
    assert.equal(receipt.parametersMatch, true);
});

test('an OpenPaaS selection with a stale saved ID must receive the native application confirmation', async () => {
    const key = 'packages.openpaas.appid';
    const platform = { categoryId: 'game', platformId: 'openpaas' };
    const target = '1234567890123456789';
    const label = target + ' (Test Game)';
    for (const confirms of [true, false]) {
        const page = new EventEmitter();
        let saved = '9876543210987654321', selected = '请选择游戏', open = false, clicks = 0;
        const control = {
            count: async () => 1, isVisible: async () => true, isEnabled: async () => true,
            getAttribute: async name => ({ id: 'game', 'aria-expanded': String(open), 'aria-controls': 'game-options' })[name],
            innerText: async () => selected,
            click: async () => { open = !open; },
            filter() { return this; },
        };
        const list = {
            count: async () => 1,
            getAttribute: async name => name === 'role' ? 'listbox' : undefined,
            waitFor: async () => assert(open),
            getByRole(_role, options) {
                if (options.includeHidden) return { evaluateAll: async () => [{ label: '新建游戏', enabled: true }, { label, enabled: true }] };
                assert.equal(options.name, label);
                return { count: async () => 1, isEnabled: async () => true, async click() {
                    clicks++;
                    open = false;
                    selected = label;
                    saved = target;
                    if (confirms) page.emit('console', { text: () => '[builder-ui][portal][env][service-apply]' });
                } };
            },
        };
        const operation = applyObservedCase({ testCase: { platform, requirements: [], operations: [
            { purpose: key, binding: { key, controlId: 'game' }, before: '', target },
        ] }, template: { [key]: { type: 'string', control: 'game' } }, identity: { adapter: 'creator3' },
        frame: { locator: selector => selector === '[id="game-options"]' ? list : control, page: () => page },
        ownsForm: async () => true, api: async method => method === 'saved-fields' ? { [key]: saved } : true,
        waitFor: async predicate => { if (!await predicate()) throw new Error('NATIVE_APPLY_NOT_CONFIRMED'); },
        onRecovery() {},
        });
        if (confirms) {
            const result = await operation;
            assert.equal(result.saved[key], target);
            assert.deepEqual(result.operations[0].steps, [target]);
        } else {
            await assert.rejects(operation, error => error.message === 'NATIVE_APPLY_NOT_CONFIRMED'
                && error.stopObservation === true && error.configuration.operations[0].steps.length === 0);
        }
        assert.equal(clicks, 1);
        assert.equal(page.listenerCount('console'), 0);
    }
});

test('successful Web tasks check their recorded output for a nonempty entry file', t => {
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'creator-build-artifact-')));
    t.after(() => rmSync(project, { recursive: true, force: true }));
    for (const builderPlatform of ['web-desktop', 'web-mobile']) {
        const outputPath = join(project, 'build', builderPlatform + '-2');
        const task = { id: builderPlatform + '-task', builderPlatform, state: 'success', outputPath };
        const file = join(outputPath, 'index.html');
        mkdirSync(outputPath, { recursive: true });
        assert.deepEqual(checkWebEntryPoint(project, task), { status: 'failed', path: file, reason: 'BUILD_ARTIFACT_MISSING' });
        writeFileSync(file, '');
        assert.equal(checkWebEntryPoint(project, task).reason, 'BUILD_ARTIFACT_EMPTY');
        writeFileSync(file, '<html></html>');
        assert.deepEqual(checkWebEntryPoint(project, task), { status: 'passed', path: file, size: 13 });
        assert.equal(checkWebEntryPoint(project, { ...task, state: 'failed' }), undefined);
        assert.equal(checkWebEntryPoint(project, { ...task, builderPlatform: 'ios' }), undefined);
    }
});

test('AGC receipts require the matching Creator layout even if the other layout exists', t => {
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'creator-agc-artifact-')));
    t.after(() => rmSync(project, { recursive: true, force: true }));
    const platformId = 'huawei-agc';
    const outputPath = join(project, 'build', 'agc');
    const expected = { platformId, outputPath, expected: {} };
    const native = { id: 'agc-task', platform: platformId, state: 'success', stage: 'build' };
    const api = { state: 'success' };
    const v2 = createCreator2BuildSession(project, {}).receipt({ ...native, distPath: outputPath }, api, expected);
    const v3 = createBuildSession(project, {}).receipt({ ...native, type: 'build',
        options: { platform: platformId, buildPath: 'project://build', outputName: 'agc' } }, api, expected);
    const legacy = 'frameworks/runtime-src/proj.android-studio';
    mkdirSync(join(outputPath, legacy), { recursive: true });
    mkdirSync(join(outputPath, 'proj'));
    writeFileSync(join(outputPath, 'proj/settings.gradle'), 'Creator 3 artifact');
    assert.equal(checkBuildArtifact(project, v2).status, 'failed');
    assert.equal(checkBuildArtifact(project, v3).file, 'proj/settings.gradle');
    assert.equal(checkBuildArtifact(project, v3).status, 'passed');
    writeFileSync(join(outputPath, legacy, 'settings.gradle'), 'Creator 2 artifact');
    rmSync(join(outputPath, 'proj/settings.gradle'));
    assert.equal(checkBuildArtifact(project, v2).file, legacy + '/settings.gradle');
    assert.equal(checkBuildArtifact(project, v2).status, 'passed');
    assert.equal(checkBuildArtifact(project, v3).status, 'failed');
});

test('a missing supplemental Creator 2 artifact is visible without failing the native receipt', t => {
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'creator-native-artifact-')));
    t.after(() => rmSync(project, { recursive: true, force: true }));
    const outputPath = join(project, 'build', 'jsb-link');
    const platformId = 'android';
    const build = createCreator2BuildSession(project, {});
    const task = build.receipt({ id: 'android-task', platform: platformId, distPath: outputPath,
        state: 'success', stage: 'build' }, { state: 'success' }, { platformId, expected: {}, outputPath });
    const evidence = checkBuildArtifact(project, task);
    assert.equal(task.state, 'success');
    assert.equal(evidence.status, 'unknown');
    assert.equal(evidence.file, 'main.js');
});

test('only generating cases updates the SUD preference, once for the whole preparation', async () => {
    const requested = [
        { categoryId: 'native', platformId: 'web-desktop' },
        { categoryId: 'native', platformId: 'web-mobile' },
    ];
    const reads = [], writes = [];
    const home = { filter: () => ({ count: async () => 1 }) };
    const hidden = { filter: () => ({ count: async () => 0 }) };
    const root = { childFrames: () => [], locator: selector => selector.includes('.home-scroll') ? home : hidden };
    const input = {
        host: { version: '3.8.7', os: 'darwin', projectPath: '/fixture/project',
            builderUiVersion: '1.1.56', builderWebVersion: '0.1.76' },
        builder: {
            getSupportedPlatforms: async () => ['openpaas'],
            preferences: {
                async disableAutomaticSudLinkage() { writes.push('openpaas'); },
                async get(platform) { reads.push(platform); },
            },
        },
        view: { root },
        readCategory: async () => 'native',
        readCatalog: async () => ({ catalog: { categories: [], platforms: [{ id: 'openpaas', categoryId: 'game' }] } }),
        readNative: async () => ({ records: [], count: 0, taskRecords: {} }),
        readQueue: async () => ({ tasks: [], free: true }),
    };
    const preparation = await observeBuilder({ ...input, platformIds: requested.map(row => row.platformId) });
    assert.equal(preparation.status, 'partial');
    assert.equal(preparation.tasks.unchanged, true);
    assert.equal(preparation.buildSubmitted, false);
    assert.deepEqual(writes, ['openpaas']);

    const execution = await observeBuilder({ ...input, build: {}, run: { id: 'fixture-execute' },
        selections: requested.map(platform => ({ platform, steps: [] })) });
    assert.equal(execution.status, 'partial');
    assert.equal(execution.buildSubmitted, false);
    assert.deepEqual(writes, ['openpaas']);
    assert.deepEqual(reads, []);
});

test('an occupied case output path is reported before launching either application', t => {
    const project = mkdtempSync(join(tmpdir(), 'creator-case-boundary-'));
    t.after(() => rmSync(project, { recursive: true, force: true }));
    const file = join(project, 'cases.json');
    writeFileSync(file, 'preserve these cases');
    const result = spawnSync(process.execPath, [
        resolve(__dirname, '../cli/index.mjs'), 'run', '--creator', '/fixture/no-creator', '--project', project,
        '--dashboard', '/fixture/no-dashboard', '--version', '3.8.7', '--platform', 'web-desktop', '--cases', file,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /CASE_FILE_EXISTS/);
    assert.equal(readFileSync(file, 'utf8'), 'preserve these cases');
});
