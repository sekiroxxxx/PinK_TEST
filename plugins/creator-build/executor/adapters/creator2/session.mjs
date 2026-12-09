import { deadline, withDeadline } from '../../../connectors/launcher/common.mjs';
import ui from '../../core/execution/builder-ui.js';
import presentation from '../../core/configuration/form-observation.js';
import fieldPolicy from '../../core/configuration/case-fields.js';
import formModel from '../creator3/form-model.js';
import nativeBuild from './frozen-build.js';

const { waitFor } = ui;

async function findPanel(browser) {
    return await waitFor(async () => {
        const candidates = browser.contexts().flatMap(context => context.pages());
        const matches = (await Promise.all(candidates.map(async page =>
            await page.evaluate(() => Boolean(globalThis.Editor?.Panel?.find('builder')?._vm)).catch(() => false) ? page : undefined
        ))).filter(Boolean);
        if (matches.length > 1) throw new Error('OBSERVATION_WINDOW_AMBIGUOUS');
        return matches[0];
    }, 15000);
}

function readQueue(root) {
    return withDeadline(() => root.evaluate(() => {
        const panel = Editor.Panel.find('builder')._vm;
        const packagePath = Editor.url('app://editor/builtin/builder/package.json');
        const { normalizeTasks } = require(require('path').join(require('path').dirname(packagePath), 'builder-api/index.js'));
        return { tasks: normalizeTasks(panel), free: !panel.task && !panel.buildAllRunning && !panel._sharedQueuePending };
    }), deadline(8000), 'builder-queue-read');
}

export async function readCreator2Queue(browser) {
    const page = await withDeadline(() => findPanel(browser), deadline(16000), 'builder-window');
    return readQueue(page.mainFrame());
}

function readFormSchema(fields) {
    const schema = { common: { properties: {} }, platformOptions: { properties: {} } };
    for (const field of fields) {
        if (!fieldPolicy.validFieldKey(field.key) || !['text','number','boolean','select','object'].includes(field.kind)) continue;
        const properties = field.owner === 'common' ? schema.common.properties : schema.platformOptions.properties;
        formModel.projectField(properties, [field.key], field, field.id);
    }
    return schema;
}

export async function openBuilder2(session) {
    if (!session.version?.startsWith('2.') || session.status().state !== 'connected') throw new Error('CREATOR2_SESSION_REQUIRED');
    const { browser, page: editorPage, project: projectPath } = session;
    const opened = () => editorPage.evaluate(() => { Editor.Panel.open('builder'); });
    await opened();
    const page = await findPanel(browser);
    const root = page.mainFrame();
    const metadata = await root.evaluate(async () => {
        const panel = Editor.Panel.find('builder')._vm;
        const packagePath = Editor.url('app://editor/builtin/builder/package.json');
        const manifest = JSON.parse(require('fs').readFileSync(packagePath, 'utf8'));
        const web = await new Promise((resolve, reject) => Editor.Ipc.sendToMain('builder:query-builder-web',
            (error, result) => error ? reject(new Error(String(error))) : resolve(result)));
        const baseline = await fetch(new URL('./baseline.json', web.url).href);
        if (!baseline.ok) throw new Error('OBSERVATION_CATALOG_UNAVAILABLE');
        const catalog = await baseline.json();
        const cards = panel._cardPlatforms().map(card => ({ runtime: card.platform, ids: card.pinkPlatformIds || [] }));
        const apiPath = require('path').join(require('path').dirname(packagePath), 'builder-api/creator.js');
        return { builderUiVersion: manifest.version, builderWebVersion: web.version, catalog, cards, apiPath };
    });
    const routes = new Map(), aliases = new Map();
    const publicCards = metadata.catalog.platforms.flatMap(entry => {
        const matching = metadata.cards.filter(card => card.ids.includes(entry.id) || card.runtime === entry.id);
        if (matching.length !== 1 || aliases.has(matching[0].runtime)) return [];
        routes.set(entry.id, matching[0].runtime);
        aliases.set(matching[0].runtime, entry.id);
        return [{ ...entry, nativeEntry: true }];
    });
    const catalog = { ...metadata.catalog, platforms: publicCards };
    const platformMap = Object.fromEntries(aliases);
    const invoke = (action, platform) => root.evaluate(async ({ apiPath, action, platform }) => {
        const panel = Editor.Panel.find('builder')._vm;
        const api = require(apiPath).createCreatorBuilderApi(panel, {});
        try {
            if (action === 'preferences') return (await api.builder.preferences.get(platform)).values;
            if (action === 'sud-linkage') {
                const key = 'runtimeSetting.autoBuildWithOtherPlatforms';
                const { values } = await api.builder.preferences.get(platform);
                if (values[key] === true) await api.builder.preferences.update(platform, { values: { [key]: false } });
                return;
            }
            throw new Error('CREATOR2_BUILDER_OPERATION_UNSUPPORTED');
        } finally { api.dispose(); }
    }, { apiPath: metadata.apiPath, action, platform });

    const navigation = async () => {
        const result = await root.evaluate(() => {
            const panel = Editor.Panel.find('builder')._vm;
            if (panel.task || panel.buildAllRunning || panel._sharedQueuePending || panel.sharedBuilderLocked) return null;
            const state = panel._applicationState();
            return { route: state.route, category: state.category || panel.activeCategory,
                platform: panel.local.actualPlatform, ...(state.route === 'form' && { rebuild: Boolean(panel.editingHistoryTaskId) }) };
        });
        if (!result) throw Object.assign(new Error('OBSERVATION_NAVIGATION_BUSY'), { code: 'OBSERVATION_NAVIGATION_BUSY' });
        return { ...result, platform: aliases.get(result.platform) || result.platform };
    };
    const openCategory = async category => {
        await root.evaluate(async id => {
            const panel = Editor.Panel.find('builder')._vm;
            await panel._applicationInvoke('home');
            await panel._applicationInvoke('category', id);
        }, category);
        await waitFor(async () => {
            const state = await navigation();
            return state.route === 'home' && state.category === category;
        });
    };
    const isForm = (state, card) => state.route === 'form' && state.category === card.category && state.platform === card.id;
    const openForm = async card => {
        await root.evaluate(async id => {
            if (!id) throw new Error('BUILDER_PLATFORM_OPEN_FAILED');
            await Editor.Panel.find('builder')._vm._cardOpenBuildConfig(id);
        }, routes.get(card.id));
        await waitFor(async () => isForm(await navigation(), card));
    };
    const readForm = async platform => await waitFor(() => root.evaluate(runtime => {
        const panel = Editor.Panel.find('builder')._vm;
        if (panel.local.actualPlatform !== runtime) return;
        const form = panel._sharedUi?.controller?.getSnapshot();
        if (!form?.fields?.length || form.lockedReason) return;
        function describe(field) {
            return { kind: field.kind, label: field.label, hidden: field.hidden === true,
                readonly: Boolean(field.readonly), required: field.required === true,
                minimum: field.minimum, maximum: field.maximum,
                ...(field.choices && { choices: field.choices.map(({ value, label }) => ({ value, label })) }),
                ...(field.properties && { properties: Object.fromEntries(Object.entries(field.properties)
                    .map(([key, child]) => [key, describe(child)])) }) };
        }
        return form.fields.filter(field => field.binding?.key).map(field => ({
            ...describe({ ...field.schema, ...field }), id: field.id, key: field.binding.key, owner: field.binding.pluginId,
        }));
    }, routes.get(platform)));

    const adapter = { root, navigation, isForm, openCategory, openForm, platformId: entry => entry.id,
        buildControl: frame => frame.getByRole('button', { name: /^(构建|Build)$/i }),
        bindForm(_root, _card, schema, fields) {
            const metadata = [];
            function visit(node, key) {
                if (node.properties) {
                    for (const [child, value] of Object.entries(node.properties)) visit(value, key ? key + '.' + child : child);
                } else if (node.builderControlId) {
                    metadata.push({ id: node.builderControlId, key, type: node.type, hidden: node.hidden });
                }
            }
            visit(schema.common, '');
            visit(schema.platformOptions, '');
            return presentation.bindFormPresentation(metadata, fields);
        },
        emptyReason: async () => 'no-cards',
        async restore(initial) {
            if (initial.platform && (await navigation()).platform !== initial.platform) {
                const original = catalog.platforms.find(entry => entry.id === initial.platform);
                if (!original) throw new Error('OBSERVATION_ORIGINAL_PLATFORM_UNAVAILABLE');
                await openCategory(original.categoryId);
                await openForm({ id: initial.platform, category: original.categoryId });
            }
            await openCategory(initial.category);
            if (initial.route === 'history') await root.evaluate(async () => {
                const panel = Editor.Panel.find('builder')._vm;
                await panel._applicationInvoke('history');
                await panel._sharedUi?.navigate('history');
            });
        },
    };
    const builder = {
        getSupportedPlatforms: async () => [...routes.keys()],
        getPlatformBuildSchema: async platform => readFormSchema(await readForm(platform)),
        preferences: {
            get: platform => invoke('preferences', routes.get(platform)),
            disableAutomaticSudLinkage: () => routes.has('openpaas') ? invoke('sud-linkage', routes.get('openpaas')) : undefined,
        },
        resolveRuntimePlatformId: async platform => routes.get(platform),
    };
    return { builder, view: { page, root },
        host: { version: session.version, projectPath, os: process.platform,
            builderUiVersion: metadata.builderUiVersion, builderWebVersion: metadata.builderWebVersion },
        createNavigationAdapter: () => adapter,
        readCatalog: async () => ({ catalog }),
        async readQueue() {
            const { tasks, free } = await readQueue(root);
            return { tasks: tasks.map(task => ({ ...task, builderPlatform: platformMap[task.platform] || task.platform })), free };
        },
        readNative: apiCount => nativeBuild.readNative(projectPath, apiCount, platformMap),
    };
}
