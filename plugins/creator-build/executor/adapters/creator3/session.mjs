import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errors } from 'playwright-core';
import { deadline, withDeadline } from '../../../connectors/launcher/common.mjs';
import builderUi from '../../core/execution/builder-ui.js';
import openPaasForm from '../../core/configuration/openpaas-form.js';
import openPaasGame from '../../core/configuration/openpaas-game.js';
import runtimeChoices from '../../core/configuration/runtime-choices.js';
import formModel from './form-model.js';
import history from '../../core/evidence/history-checks.js';
import taskEvidence from './task-evidence.js';

const { waitFor } = builderUi;
const { isTerminalState } = history;
const { persistedTasks } = taskEvidence;
const surface = '.builder-application-back,.platform-card,.home-scroll,.home-scenario-coming-soon,.home-empty-platforms,.history-list-scroll';

async function waitForBuilder(check, reason, signal) {
    try {
        return await withDeadline(() => waitFor(() => {
            if (signal?.aborted) throw new Error('RUN_STOP_REQUESTED');
            return check();
        }, 15000), deadline(16000), reason);
    }
    catch (error) {
        if (error.message !== 'OBSERVATION_VIEW_NOT_READY') throw error;
        throw new Error(reason, { cause: error });
    }
}

async function findBuilder(browser, editorPage) {
    const subwindow = new URL('sub.html', editorPage.url()).pathname;
    const candidates = browser.contexts().flatMap(context => context.pages()).filter(page => {
        const url = URL.parse(page.url());
        return page === editorPage || url?.protocol === 'file:' && url.pathname === subwindow;
    });
    const views = await Promise.all(candidates.map(async page => {
        const root = page.mainFrame();
        try {
            // A newly created Electron target can have a URL before its
            // execution context exists. Bound the locator operation itself.
            await root.locator(surface).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 300 });
            return { page, root };
        } catch (error) {
            if (!(error instanceof errors.TimeoutError) && !page.isClosed() && !root.isDetached()) throw error;
        }
    }));
    const matches = views.filter(Boolean);
    if (matches.length > 1) throw new Error('OBSERVATION_WINDOW_AMBIGUOUS');
    return matches[0];
}

export async function readCreator3Queue(editorPage) {
    const result = await withDeadline(() => editorPage.evaluate(() =>
        Editor.Message.request('builder', 'query-tasks-info', { type: 'build' })),
    deadline(8000), 'builder-queue-read');
    if (!result?.queue || typeof result.queue !== 'object' || Array.isArray(result.queue)
        || typeof result.free !== 'boolean') throw new Error('BUILDER_QUEUE_INVALID');
    const tasks = Object.entries(result.queue).flatMap(([id, task]) => {
        if (!task || String(task.id) !== id || typeof task.state !== 'string') throw new Error('BUILDER_QUEUE_INVALID');
        return task.type === 'build' ? [task] : [];
    });
    return { tasks, free: result.free };
}

export function readCreator3QueueWhenReady(editorPage) {
    return waitForBuilder(async () => {
        try { return await readCreator3Queue(editorPage); }
        catch (error) {
            if (!error.message.includes('Message does not exist: builder - query-tasks-info')) throw error;
        }
    }, 'BUILDER_QUEUE_NOT_READY');
}

export async function openBuilder(session, { signal } = {}) {
    if (!session.version?.startsWith('3.') || session.status().state !== 'connected' || !session.page || !session.browser) {
        throw new Error('CREATOR3_SESSION_REQUIRED');
    }
    const { page: editorPage, browser } = session;
    const web = await waitForBuilder(async () => {
        const available = await editorPage.evaluate(async () => {
            try {
                return await Editor.Message.request('builder-ui', 'query-builder-web');
            } catch (error) {
                if (error.message !== 'Message does not exist: builder-ui - query-builder-web') throw error;
            }
        });
        if (available?.url && available.version) return available;
    }, 'BUILDER_EXTENSION_NOT_READY', signal);

    let view = await withDeadline(() => findBuilder(browser, editorPage), deadline(8000), 'builder-window');
    if (!view) {
        await waitForBuilder(() => editorPage.evaluate(async () => {
            try {
                return await Editor.Message.request('asset-db', 'query-ready') === true;
            } catch (error) {
                if (error.message !== 'Message does not exist: asset-db - query-ready') throw error;
                return false;
            }
        }), 'CREATOR_PROJECT_NOT_READY', signal);
        if (signal?.aborted) throw new Error('RUN_STOP_REQUESTED');
        let openError;
        // Some editor versions resolve Panel.open only after the native
        // window is ready. Use the render target as the readiness evidence.
        void editorPage.evaluate(() => Editor.Panel.open('builder-ui')).catch(error => { openError = error; });
        view = await waitForBuilder(async () => {
            if (openError) throw openError;
            return findBuilder(browser, editorPage);
        }, 'BUILDER_SURFACE_NOT_READY', signal);
    }
    const renderer = await waitForBuilder(() => view.root.evaluate(() => {
        const packages = Editor.Package.getPackages({ name: 'builder-ui', enable: true });
        const paths = [...new Set(packages.map(pkg => pkg.path))];
        const versions = [...new Set(packages.map(pkg => pkg.version))];
        if (paths.length !== 1 || versions.length !== 1 || !paths[0] || !versions[0]) {
            throw new Error('BUILDER_IDENTITY_UNVERIFIED');
        }
        const modulePath = require.resolve(require('path').join(paths[0], 'dist/builder-api/creator.js'));
        if (!require.cache[modulePath]?.exports.acquireCreatorBuilderApi) return;
        return { modulePath, creatorVersion: Editor.App.version, builderUiVersion: versions[0] };
    }), 'BUILDER_PRODUCT_MODEL_NOT_READY', signal);
    if (renderer.creatorVersion !== session.version || !web.version) throw new Error('BUILDER_IDENTITY_UNVERIFIED');

    // Use the model already loaded by the real panel for queries and the test project's SUD preference.
    const callBuilderModel = (kind, platform) => withDeadline(() => view.root.evaluate(async ({ modulePath, kind, platform }) => {
        const acquire = require.cache[modulePath]?.exports.acquireCreatorBuilderApi;
        if (!acquire) throw new Error('BUILDER_PRODUCT_MODEL_NOT_READY');
        const api = await acquire();
        try {
            if (kind === 'platforms') return await api.builder.getSupportedPlatforms();
            if (kind === 'registered-platform-display') {
                const path = require('path');
                const base = path.dirname(path.dirname(modulePath));
                const manager = require.cache[path.join(base, 'host/plugin.js')]?.exports.pluginManager;
                const home = require.cache[path.join(base, 'host/components/platform-home-options.js')]?.exports;
                const translate = require.cache[path.join(base, 'share/i18n.js')]?.exports.t;
                if (!manager || !home?.categorizePlatform || !home.isHiddenByOS) return [];
                return Object.entries(manager.getSupportPlatformInfoMap()).flatMap(([id, record]) => {
                    if (home.isHiddenByOS(id)) return [{ id, hiddenOnHost: true }];
                    const title = record?.label?.startsWith?.('i18n:') ? translate?.(record.label) : record?.label;
                    if (typeof title !== 'string' || !title.trim()) return [];
                    return [{ id, categoryId: home.categorizePlatform(id, true), title, nativeEntry: true }];
                });
            }
            if (kind === 'schema') {
                const schema = await api.builder.getPlatformBuildSchema(platform);
                const path = require('path');
                const base = path.dirname(path.dirname(modulePath));
                const manager = require.cache[path.join(base, 'host/plugin.js')]?.exports.pluginManager;
                const translate = require.cache[path.join(base, 'share/i18n.js')]?.exports.t;
                const builtinPath = path.join(base, 'adapters/builtin-view-schemas.js');
                const builtin = require('fs').existsSync(builtinPath) ? require(builtinPath).builtinViewSchemas : undefined;
                // Some native package controls project their choices from their registered
                // UI View instead of listing the choices in the build schema.
                for (const plugin of schema?.platformOptions?.plugins || []) {
                    const options = manager?.getPlatformRawOptions?.(platform, plugin.pluginId);
                    for (const [key, field] of Object.entries(plugin.properties || {})) {
                        const items = options?.[key]?.render?.items ?? builtin?.[plugin.pluginId]?.[key]?.render?.items;
                        if (field.enum || !['string', 'number', 'integer'].includes(field.type) || !Array.isArray(items) || !items.length) continue;
                        const type = field.type === 'integer' ? 'number' : field.type;
                        if (!items.every(item => typeof item?.value === type && typeof item?.label === 'string')) continue;
                        const labels = items.map(({ label }) => label.startsWith('i18n:') ? translate?.(label) : label);
                        const values = items.map(({ value }) => value);
                        if (labels.every(Boolean) && new Set(labels).size === labels.length && new Set(values).size === values.length)
                            Object.assign(field, { enum: values, enumDescriptions: labels });
                    }
                }
                const view = platform === 'openpaas' && builtin?.openpaas;
                return { schema, ...(view && { openPaasView: { deviceOrientation: view.deviceOrientation,
                    networkTimeout: view.networkTimeout } }) };
            }
            if (kind === 'preferences') return await api.builder.preferences.get(platform);
            if (kind === 'agc-config-state') {
                const options = await api.builder.preferences.get(platform);
                const stored = options?.packages?.['huawei-agc']?.serviceConfigPath;
                if (typeof stored !== 'string' || !stored) return { present: false, valid: false };
                const file = Editor.UI?.__protected__?.File || Editor.UI?.File;
                const decodeFileUrl = value => {
                    try { return require('url').fileURLToPath(value); }
                    catch { return value.slice('file://'.length); }
                };
                const path = stored.startsWith('project://') ? file?.resolveToRaw(stored)
                    : stored.startsWith('file://') ? decodeFileUrl(stored) : stored;
                const check = await api.builder.checkBuildOption(platform, 'packages.huawei-agc.serviceConfigPath', path || '', options);
                return { present: true, path, valid: check.valid === true || check.level === 'warn', reason: check.message };
            }
            if (kind === 'disable-automatic-sud-linkage') {
                return await api.builder.preferences.update('openpaas', { packages: { openpaas: { autoBuildWithOtherPlatforms: false } } });
            }
            if (kind === 'runtime-platform') return await api.builder.resolveRuntimePlatformId(platform);
            throw new Error('BUILDER_MODEL_OPERATION_UNSUPPORTED');
        } finally {
            api.dispose();
        }
    }, { modulePath: renderer.modulePath, kind, platform }), deadline(8000), 'builder-model');

    function readFormState(platform, mode, contextId) {
        return view.root.evaluate(({ modulePath, platform, mode, contextId }) => {
            const path = require('path');
            const root = path.dirname(path.dirname(modulePath));
            const toggleDebug = require.cache[path.join(root, 'host/index.js')]?.exports.methods?.['change-debug-mode'];
            if (typeof toggleDebug !== 'function') return { supported: false };

            // Builder exposes its panel host for CDP acceptance. Restore the
            // debug setting in the same turn and return only form metadata.
            const restoreDebug = !window.pluginManager;
            if (restoreDebug) toggleDebug();
            let panel;
            try { panel = window.__builderVm; }
            finally { if (restoreDebug) toggleDebug(); }
            const { controller, port } = panel?._sharedUi || {};
            const hasActionLock = () => port?.locked === true || port?.interaction === true || port?.patching === true
                || panel?.sharedSubmitting === true || panel?.settingsType === 'check';
            const readOpenPaasChoices = () => {
                const state = port?.openpaas;
                if (!state?.view || state.context !== panel.sharedContextId || panel.task?.options !== state.options) {
                    return { state: 'unconfirmed' };
                }
                if (panel.sharedOpenPaasLoading === true) return { state: 'loading' };
                if (state.view.error) {
                    // Transport only the error category. Provider messages may contain credentials.
                    const message = String(state.view.error);
                    const status = Number(/\bHTTP(?:\/\d(?:\.\d)?)?\s*[:=]?\s*([45]\d\d)\b/i.exec(message)?.[1]);
                    if (/\bmissing\b.{0,70}\b(?:token|access_token)\b|\b(?:token|access_token)\b.{0,40}\b(?:missing|empty)\b/i.test(message))
                        return { state: 'failed', failure: 'missingCredential' };
                    if (status === 401 || /unauthorized|登录过期|请先登录|未登录|login required/i.test(message))
                        return { state: 'failed', failure: 'auth' };
                    if (status === 403 || /forbidden|无权限|权限不足/i.test(message))
                        return { state: 'failed', failure: 'forbidden' };
                    if (status) return { state: 'failed', failure: 'service' };
                    if (/network|fetch failed|failed to fetch|timed?\s*out|ECONN|EAI_AGAIN|ENOTFOUND|网络|超时/i.test(message))
                        return { state: 'failed', failure: 'network' };
                    return { state: 'failed' };
                }
                if (panel.sharedOpenPaasLoading !== false || !Array.isArray(state.view.games)) return { state: 'unconfirmed' };
                if (!state.view.games.length) return { state: 'empty' };
                if (!state.view.games.every(game => typeof game?.id === 'string' && /^\d+$/.test(game.id))) return { state: 'failed' };
                return { state: 'ready', choices: state.view.games.map(({ id, label }) => ({ value: id, label })) };
            };
            if (mode === 'choices') {
                if (panel?.sharedContextId !== contextId || panel.task?.options?.platform !== platform
                    || panel.showSettings === false) return { state: 'changed' };
                if (hasActionLock() || panel.isDBReady === false || port?.schemaError || port?.projectionFailure)
                    return { state: 'blocked' };
                return { ...readOpenPaasChoices(), presentationLocked: port?.initialPackageValidationRequest !== undefined };
            }
            if (typeof controller?.getSnapshot !== 'function') return null;
            const snapshot = controller.getSnapshot();
            if (snapshot?.platform !== platform || !snapshot.fields?.length) return null;
            const game = mode === 'prepare' && platform === 'openpaas'
                && snapshot.fields.find(field => field.binding?.pluginId === 'openpaas' && field.binding.key === 'appid'
                    && field.binding.builtin === true && !field.hidden && !field.unsupportedReason
                    && (!field.readonly || panel.sharedOpenPaasLoading === true));
            const gameChoices = game && readOpenPaasChoices();
            // Creator 3 holds initialPackageValidationRequest through the cold SUD refresh.
            // Its current model metadata is readable while the native controls are locked.
            const candidateLock = Boolean(snapshot.lockedReason && gameChoices?.state === 'loading'
                && snapshot.contextId && port.schemaContext === snapshot.contextId && panel.sharedContextId === snapshot.contextId
                && port.schemaPlatform === platform && panel.task?.options?.platform === platform
                && panel.configurationState?.optionsReady === true && panel.isDBReady === true
                && Number.isInteger(port.initialPackageValidationRequest)
                && port.locked === false && port.interaction === false && panel.sharedSubmitting === false
                && !hasActionLock() && !port.schemaError && !port.projectionFailure);
            if (snapshot.lockedReason && !candidateLock) return null;
            function descriptor(field) {
                return {
                    kind: field.kind, label: field.label, readonly: field.readonly !== undefined && field.readonly !== false,
                    required: field.required === true, minimum: field.minimum, maximum: field.maximum,
                    ...(Array.isArray(field.choices) && {
                        choices: field.choices.map(({ value, label, disabled, missing }) => ({ value, label, disabled, missing })),
                    }),
                    ...(field.properties && { properties: Object.fromEntries(Object.entries(field.properties)
                        .map(([key, child]) => [key, descriptor(child)])) }),
                };
            }
            return { supported: true, ...(game && { contextId: snapshot.contextId, gameChoices, candidateLock }),
                fields: snapshot.fields.map(field => ({
                    ...descriptor({ ...field.schema, ...field }),
                    id: field.id, hidden: field.hidden === true, unsupported: Boolean(field.unsupportedReason),
                    ...(field.binding && { binding: { pluginId: field.binding.pluginId, key: field.binding.key } }),
                    ...(field.kind === 'custom' && !field.hidden && field.view?.pluginId && { view: { pluginId: field.view.pluginId } }),
                    ...(!field.binding && field.id === 'mainBundleCompressionType' && { selectedChoice: field.value }),
                })) };
        }, { modulePath: renderer.modulePath, platform, mode, contextId });
    }

    let scenes;
    async function readSchema(platform, forPreparation = false) {
        const { schema, openPaasView } = await callBuilderModel('schema', platform);
        const model = await waitForBuilder(() => readFormState(platform, forPreparation ? 'prepare' : 'schema'),
            'BUILDER_FORM_MODEL_NOT_READY', forPreparation ? signal : undefined);
        if (model.supported) formModel.projectBuilderForm(schema, model.fields);
        else openPaasForm.projectOpenPaasForm(schema, openPaasView);
        const common = schema?.common?.properties;
        if (!common) return schema;
        if (common.nativeCodeBundleMode && !common.nativeCodeBundleMode.enum) {
            // These values and labels are supplied by Builder's shared form projection.
            Object.assign(common.nativeCodeBundleMode, { enum: ['wasm', 'asmjs', 'both'],
                enumDescriptions: ['Wasm', 'Asmjs', 'Wasm + Asmjs'] });
        }
        if (common.startScene && !common.startScene.enum) {
            scenes ??= waitForBuilder(() => editorPage.evaluate(async () => {
                if (!await Editor.Message.request('asset-db', 'query-ready')) return null;
                const assets = await Editor.Message.request('asset-db', 'query-assets', { type: 'scene' });
                if (!Array.isArray(assets)) return null;
                return assets.filter(asset => typeof asset.uuid === 'string' && typeof asset.url === 'string')
                    .map(({ uuid, url }) => ({ uuid, url }));
            }), 'builder-scene-catalog').catch(() => null);
            const assets = await scenes;
            if (assets?.length) Object.assign(common.startScene, {
                enum: assets.map(asset => asset.uuid), enumDescriptions: assets.map(asset => asset.url),
            });
            else common.startScene.inventoryReason = assets ? 'SCENE_CATALOG_EMPTY' : 'SCENE_CATALOG_UNAVAILABLE';
        }
        if (!forPreparation) return schema;
        const observation = { schema, hasModel: model.supported };
        if (!model.gameChoices) return observation;
        const resolved = await runtimeChoices.waitForRuntimeChoices(async () => {
            const state = await withDeadline(() => readFormState(platform, 'choices', model.contextId),
                deadline(2500), 'builder-runtime-choices').catch(() => ({ state: 'failed', presentationLocked: true }));
            if (state?.state === 'changed')
                throw Object.assign(new Error('OBSERVATION_FORM_CHANGED'), { stopObservation: true });
            if (state?.state === 'blocked')
                throw Object.assign(new Error('BUILDER_FORM_STATE_UNSAFE'), { stopObservation: true });
            return state?.state ? state : { state: 'unconfirmed' };
        }, model.gameChoices, { signal });
        const { presentationLocked, ...choices } = resolved;
        const modelOnly = model.candidateLock && (presentationLocked || ['timeout', 'unconfirmed'].includes(choices.state));
        return { ...observation, modelOnly, runtimeChoices: { [openPaasGame.gameKey]: choices } };
    }
    const builder = {
        getSupportedPlatforms: () => callBuilderModel('platforms'),
        getPlatformBuildSchema: readSchema,
        getPlatformFormObservation: platform => readSchema(platform, true),
        readAgcConfig: platform => callBuilderModel('agc-config-state', platform),
        preferences: {
            get: platform => callBuilderModel('preferences', platform),
            disableAutomaticSudLinkage: () => callBuilderModel('disable-automatic-sud-linkage'),
        },
        resolveRuntimePlatformId: platform => callBuilderModel('runtime-platform', platform),
    };
    view.page.setDefaultTimeout(8000);
    const projectPath = session.project;
    return {
        view, builder,
        host: {
            version: session.version, os: process.platform, projectPath,
            builderUiVersion: renderer.builderUiVersion, builderWebVersion: web.version,
        },
        readQueue: () => readCreator3Queue(editorPage),
        async readCatalog() {
            const url = new URL('./baseline.json', web.url).href;
            const catalog = await view.root.evaluate(async url => {
                const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
                if (!response.ok) throw new Error('OBSERVATION_CATALOG_UNAVAILABLE');
                return response.json();
            }, url);
            if (!Array.isArray(catalog?.platforms)) return { catalog };
            const registered = await callBuilderModel('registered-platform-display');
            const known = new Set(catalog.platforms.map(platform => platform.id));
            catalog.platforms.push(...registered.filter(platform => !platform.hiddenOnHost && !known.has(platform.id)));
            return { catalog, hiddenOnHost: registered.filter(platform => platform.hiddenOnHost).map(platform => platform.id) };
        },
        openCategory(category) {
            return editorPage.evaluate(category => Editor.Message.request('builder-ui', 'open-category', category), category);
        },
        async openPlatform(platform) {
            const response = await editorPage.evaluate(id => Editor.Message.request('builder-ui', 'open-platform-settings', id), platform);
            if (response?.ok !== true || response.platform !== platform) throw new Error('BUILDER_PLATFORM_OPEN_FAILED: ' + platform);
        },
        async readCategory() {
            const file = join(projectPath, 'profiles/v2/packages/builder-ui.json');
            for (let attempt = 0; ; attempt++) {
                try {
                    const profile = JSON.parse(await readFile(file, 'utf8'));
                    return profile.panelNavigation?.category || profile.panelCategory;
                } catch (error) {
                    if (error.code === 'ENOENT') return;
                    const transient = process.platform === 'win32' && (error instanceof SyntaxError
                        || ['EBUSY', 'EPERM', 'EACCES'].includes(error.code));
                    if (!transient || attempt >= 5) throw error;
                    await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
                }
            }
        },
        readNative(apiCount, { allowActive = false } = {}) {
            const taskRecords = persistedTasks(projectPath, { allowUninitialized: !apiCount }) || {};
            const tasks = Object.values(taskRecords);
            const idle = tasks.every(task => isTerminalState(task.state));
            if (!idle && !allowActive) throw new Error('OBSERVATION_NATIVE_TASK_STATE_UNSAFE');
            return { records: taskRecords, taskRecords, count: tasks.length, idle };
        },
    };
}
