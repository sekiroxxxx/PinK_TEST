'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { observeBuilder } = require('../executor/core/execution/builder-observation');
const { matchPlatformCards } = require('../executor/core/configuration/form-observation');
const { prepareAutomaticVersion } = require('../executor/core/planning/automatic-version');

const platforms = [
    { id: 'web-desktop', title: 'Web Desktop', categoryId: 'native' },
    { id: 'duplicate-a', title: 'Same', categoryId: 'native' },
    { id: 'duplicate-b', title: 'Same', categoryId: 'native' },
];
const catalog = { categories: [{ id: 'native' }], platforms };

test('Creator 2 keeps unknown and conflicting runtime identities alongside resolved aliases', async () => {
    const { platformInventory } = await import('../executor/adapters/creator2/session.mjs');
    const inventory = platformInventory(catalog, [
        { runtime: 'web', ids: ['web-desktop'] },
        { runtime: 'new', ids: ['new'], title: 'New Platform' },
        { runtime: 'runtime-a', ids: ['duplicate-a'] },
        { runtime: 'runtime-b', ids: ['duplicate-a'] },
        { runtime: 'new-valid', ids: [], categoryId: 'native', title: 'New native platform' },
    ]);
    assert.deepEqual([...inventory.routes], [['web-desktop', 'web'], ['new-valid', 'new-valid']]);
    assert.equal(inventory.aliases.get('web'), 'web-desktop');
    assert.deepEqual(inventory.registered, ['web-desktop', 'new-valid', 'new', 'runtime-a', 'runtime-b']);
    assert.deepEqual(inventory.unresolved.map(row => [row.id, row.reason]), [
        ['new', 'platform-not-in-catalog'], ['runtime-a', 'ambiguous-platform-binding'], ['runtime-b', 'ambiguous-platform-binding'],
    ]);
});

test('duplicate rendered labels affect only their own platform', () => {
    const result = matchPlatformCards(platforms, 'native', [{ label: 'Web Desktop' }, { label: 'Web Desktop' }, { label: 'Unknown' }]);
    assert.equal(result[0].reason, 'ambiguous-card');
    assert.equal(result[0].id, 'web-desktop');
    assert.equal(result[1].reason, undefined);
});

function fixture(initial, requested) {
    let state = initial;
    const calls = [];
    const root = { evaluate: async () => {}, locator: () => ({
        filter() { return this; }, first() { return this; }, waitFor: async () => {}, count: async () => 0,
        evaluateAll: async () => [{ label: 'Same' }, { label: 'Web Desktop' }], allTextContents: async () => [],
    }) };
    const adapter = {
        root, platformId: entry => entry.id, navigation: async () => state,
        isForm: (current, card) => current.route === 'form' && current.title === card.label,
        async openCategory(category) { calls.push('category'); state = { route: 'home', category }; },
        async openForm(card) { calls.push(card.id); state = { route: 'form', title: card.label, category: card.category }; },
        async restore(original) { calls.push('restore'); state = original; },
    };
    const builder = {
        getSupportedPlatforms: async () => [...platforms.map(row => row.id), 'openpaas', 'unmapped'],
        preferences: { disableAutomaticSudLinkage: async () => calls.push('sud') },
        async getPlatformFormObservation(id) {
            calls.push('read-' + id);
            return { hasModel: true, schema: { common: { properties: {} }, platformOptions: { plugins: [] } } };
        },
    };
    const input = { host: { version: '3.8.7', os: 'darwin', projectPath: '/fixture', builderUiVersion: '1', builderWebVersion: '1' },
        view: { root }, platformIds: requested, builder, createNavigationAdapter: () => adapter,
        readQueue: async () => ({ free: true, tasks: [] }), readNative: async () => ({ count: 0, records: {}, taskRecords: {} }),
        readCatalog: async () => ({ catalog, unresolved: [{ id: 'unmapped', title: 'Unmapped', reason: 'platform-not-in-catalog' }] }) };
    return { input, calls };
}

test('same-title catalog entries do not prevent reading the adjacent Web Desktop form', async () => {
    const { input, calls } = fixture({ route: 'home', category: 'native' });
    const report = await observeBuilder(input);
    assert.equal(report.status, 'partial');
    assert.equal(report.tasks.unchanged, true);
    assert.deepEqual(calls, ['sud', 'category', 'category', 'web-desktop', 'read-web-desktop', 'restore']);
    assert.equal(report.platforms[0].status, 'read');
    assert.deepEqual(report.platforms.slice(1, 3).map(row => row.reason), ['ambiguous-card', 'ambiguous-card']);
    assert.equal(report.platforms.at(-1).cardLabel, 'Unmapped');
    const plan = prepareAutomaticVersion({ ...report, cases: [{ platform: { categoryId: 'native', platformId: 'web-desktop' } }] },
        { targetItemId: 'A', makeExecution: () => async () => {} });
    assert.deepEqual(plan.groups.map(row => row.platformId), ['web-desktop']);
    assert.equal(plan.discovery.platforms.at(-1).readiness, 'blocked');
});

test('a history edit is preserved before any navigation, preference update or configuration read', async () => {
    for (const requested of [['web-desktop'], []]) {
        const { input, calls } = fixture({ route: 'form', category: 'native', title: 'Web Desktop', rebuild: true }, requested);
        const report = await observeBuilder(input);
        assert.deepEqual(calls, []);
        assert.ok(report.platforms.every(row => row.status === 'failed' && row.reason.includes('历史构建')));
        assert.equal(report.preserveWindow, true);
        assert.equal(report.buildSubmitted, false);
        assert.equal(report.restoration.status, 'not-needed');
        assert.equal(report.tasks.unchanged, true);
    }
});
