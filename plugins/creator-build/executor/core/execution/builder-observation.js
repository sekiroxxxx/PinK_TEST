'use strict';

const { createHash } = require('crypto');
const { isDeepStrictEqual } = require('util');
const { collectObservation, buildPlan, waitFor, visibleForm } = require('./builder-ui');
const { navigationAdapter } = require('../../adapters/creator3/navigation');
const { queueIsIdle, activeQueueError, activeQueueCode } = require('../evidence/history-checks');
const { fieldDefinitions, readFieldValue } = require('../configuration/case-fields');
const { prepareBuildIntent } = require('../planning/prepare-plan');
const { buildPlatformScope } = require('../planning/build-platform-scope');
const { readBuildReceipts, orderBuildRecords, caseTasks, terminalBuild } = require('./build-receipts');
const { compressionTargets, generatedName } = require('../planning/case-steps');
const { lockedRemoteValue, supportsBundleLink } = require('../configuration/main-bundle-configuration');
const { caseTemplate } = require('../configuration/case-templates');
const { supportsAgcMaterial } = require('../configuration/agc-material');

function resolveBuildTargets(identity, testCase, targets, schema) {
    const template = fieldDefinitions(identity, schema);
    const steps = testCase.intent.steps;
    const purposes = new Set(steps.map(step => step.purpose));
    const explicit = steps.filter(step => step.rule === undefined);
    const remoteValue = supportsBundleLink(identity, template) ? lockedRemoteValue(targets?.compression) : undefined;
    if (remoteValue !== undefined && targets.remote === remoteValue) {
        purposes.add('remote');
        template.remote ||= caseTemplate(identity).remote;
    }
    if (!targets || Object.getPrototypeOf(targets) !== Object.prototype
        || explicit.some(({ purpose, target }) => !Object.prototype.hasOwnProperty.call(targets, purpose)
            || !isDeepStrictEqual(targets[purpose], target))
        || Object.entries(targets).some(([purpose, value]) => !purposes.has(purpose) || typeof value !== template[purpose]?.type)) {
        throw new Error('BUILD_TARGETS_OUTSIDE_INTENT');
    }
    const name = generatedName(testCase.platform);
    for (const step of steps.filter(step => step.rule !== undefined && Object.prototype.hasOwnProperty.call(targets, step.purpose))) {
        const allowed = step.rule === 'generated-name' ? [name, name + '_2'] : compressionTargets;
        if (!allowed.includes(targets[step.purpose])) throw new Error('BUILD_RULE_TARGET_INVALID');
    }
    return { ...testCase, operations: Object.entries(targets).map(([purpose, target]) =>
        ({ binding: { key: template[purpose].key }, target })) };
}

function summarizeTasks(value, count) {
    const canonical = node => {
        if (Array.isArray(node)) return node.map(canonical);
        if (!node || typeof node !== 'object') return node;
        return Object.fromEntries(Object.keys(node).sort().map(key => [key, canonical(node[key])]));
    };
    return { count, sha256: createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex') };
}

// Schema constraints and field names are retained. Values that can come from
// the project's saved configuration are never written to an observation.
function publicSchema(node, sensitive = false) {
    if (Array.isArray(node)) return node.map(value => publicSchema(value, sensitive));
    if (!node || typeof node !== 'object') return node;
    return Object.fromEntries(Object.entries(node).filter(([key]) => !/^(default|current|currentValue|value|examples?|const|builderSelectedChoice)$/i.test(key)
        && !(sensitive && /^(enum|enumDescriptions|choices|options|placeholder|builderUnavailableChoices)$/i.test(key)))
        .map(([key, value]) => [key, publicSchema(value, sensitive || /password|secret|token|appid|game.?id|xxtea|certificate|private|keystore/i.test(key))]));
}

function normalizeCatalog(catalog) {
    if (!catalog || !Array.isArray(catalog.categories) || !Array.isArray(catalog.platforms)) throw new Error('OBSERVATION_CATALOG_INVALID');
    const categories = new Map();
    for (const item of catalog.categories) {
        if (!item || typeof item.id !== 'string' || !item.id || categories.has(item.id)) throw new Error('OBSERVATION_CATEGORY_INVALID');
        categories.set(item.id, { id: item.id, label: item.titleZh || item.title || item.id, source: 'catalog' });
    }
    const ids = new Set();
    const platforms = catalog.platforms.map(item => {
        if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id)
            || typeof item.categoryId !== 'string' || !item.categoryId) throw new Error('OBSERVATION_PLATFORM_CATALOG_INVALID');
        ids.add(item.id);
        if (!categories.has(item.categoryId)) categories.set(item.categoryId, { id: item.categoryId, label: item.categoryId, source: 'catalog-platform' });
        return { id: item.id, categoryId: item.categoryId, title: item.title, titleZh: item.titleZh,
            ...(item.nativeEntry === true && { nativeEntry: true }) };
    });
    return { categories: Array.from(categories.values()), platforms };
}

async function observeBuilder({ host, builder, view, platformIds, selections, run, build, readCatalog, signal,
    refreshAndroidForm, androidToolsPending = [], formChecks,
    openCategory, openPlatform, readCategory, readNative, readQueue, createNavigationAdapter = navigationAdapter }) {
    const report = { kind: 'creator-builder-observation', formatVersion: 1, status: 'failed', buildSubmitted: false,
        identity: { creatorVersion: host.version, os: host.os, builderUiVersion: host.builderUiVersion,
            builderWebVersion: host.builderWebVersion, projectPath: host.projectPath },
        startedAt: new Date().toISOString(), tasks: {}, restoration: { status: 'not-needed' } };
    const identity = { ...report.identity, adapter: 'creator' + host.version[0] };
    const readTasks = async ({ allowActive = false } = {}) => {
        const queue = await readQueue();
        const idle = queueIsIdle(queue);
        if (!allowActive && !idle) throw activeQueueError();
        const { tasks } = queue;
        const native = await readNative(tasks.length, { allowActive });
        if (!allowActive && native.idle === false) throw new Error('OBSERVATION_NATIVE_TASK_STATE_UNSAFE');
        return { tasks, native, idle: idle && native.idle !== false, taskIds: tasks.map(task => String(task.id)), summary: {
            api: summarizeTasks(tasks.slice().sort((a, b) => String(a.id).localeCompare(String(b.id))), tasks.length),
            native: summarizeTasks(native.records, native.count),
        } };
    };
    const schemas = new Map();
    let baseline, prepared, resolved, lastResolvedIndex = -1;
    const completed = [];
    const newTasks = records => Object.keys(records).filter(id => !Object.prototype.hasOwnProperty.call(baseline.native.taskRecords, id));
    function assertBuildScope(current) {
        const added = newTasks(current.native.taskRecords);
        const evicted = new Set(build.evictedTaskIds?.(baseline.native, current.native));
        const historyValid = Object.entries(baseline.native.taskRecords).every(([id, task]) => {
            if (evicted.has(id)) return !Object.hasOwn(current.native.taskRecords, id);
            return isDeepStrictEqual(current.native.taskRecords[id], task);
        });
        if (added.length > 2 || current.taskIds.filter(id => !baseline.taskIds.includes(id)).length > 2 || !historyValid) {
            throw new Error('BUILD_TASK_SET_CHANGED');
        }
        const records = added.map(id => current.native.taskRecords[id]);
        return { records, evicted };
    }
    function readReceipts() {
        return readBuildReceipts({
            readNative: () => readNative(baseline.taskIds.length, { allowActive: true }),
            readRecentTasks: async () => (await readQueue()).tasks,
            baselineTaskIds: baseline.taskIds,
            assertScope: current => orderBuildRecords(assertBuildScope(current).records, prepared, build).map(record => record.id),
            isNativeSettled: build.isNativeSettled,
            receipt: (record, task, index) => build.receipt(record, task, prepared, index > 0),
        });
    }
    async function followBuild(taskId) {
        const current = await readTasks({ allowActive: true });
        const scope = assertBuildScope(current);
        const records = orderBuildRecords(scope.records, prepared, build);
        if (records[0]?.id !== taskId) throw new Error('BUILD_TASK_SCOPE_MISMATCH');
        const tasksById = new Map(current.tasks.map(row => [String(row.id), row]));
        if (tasksById.size !== current.tasks.length) throw new Error('BUILD_TASK_QUERY_INVALID');
        const terminal = build.isNativeSettled || terminalBuild;
        const receipts = records.map((record, index) => build.receipt(record, tasksById.get(record.id), prepared, index > 0));
        const allTerminal = receipts.every(task => task.state !== 'running');
        const settled = allTerminal && current.idle;
        // A linked build can legitimately outlive its primary. Compare the two
        // sources for each task separately before starting a confirmation timer.
        const reconciling = !settled && (current.idle || allTerminal || records.some(record => {
            const apiTask = tasksById.get(record.id);
            return !apiTask || terminal(record) !== terminal(apiTask);
        }));
        if (settled) {
            const ids = records.map(record => record.id);
            const expectedIds = [...baseline.taskIds.filter(id => !scope.evicted.has(id)), ...ids];
            if (current.taskIds.length !== expectedIds.length || expectedIds.some(id => !tasksById.has(id)))
                throw new Error('BUILD_TASK_SET_CHANGED');
            if (build.expectsLinked?.(records[0]) && records.length !== 2) throw new Error('BUILD_TASK_LINK_UNVERIFIED');
            completed.push(...ids);
            baseline = current;
            prepared = undefined;
        }
        const [task, ...linkedTasks] = receipts;
        const activeTask = receipts.find(row => row.state === 'running') || task;
        run.onProgress?.({ platformId: activeTask.builderPlatform, taskId: activeTask.id, stage: activeTask.stage,
            fraction: activeTask.progress, state: settled ? activeTask.state : reconciling ? 'settling' : 'running' });
        return { task, linkedTasks, settled, reconciling };
    }
    try {
        if (signal?.aborted) throw new Error('RUN_STOP_REQUESTED');
        const initial = await readTasks();
        if (build && !isDeepStrictEqual(initial.taskIds.slice().sort(), Object.keys(initial.native.taskRecords).sort())) {
            throw new Error('BUILD_TASK_BASELINE_MISMATCH');
        }
        baseline = initial;
        report.tasks.before = baseline.summary;
        const registered = await builder.getSupportedPlatforms();
        if (!Array.isArray(registered) || new Set(registered).size !== registered.length
            || registered.some(id => typeof id !== 'string' || !id)) throw new Error('OBSERVATION_REGISTRY_INVALID');
        report.registeredPlatformIds = registered;
        const live = await readCatalog();
        report.catalog = normalizeCatalog(live.catalog);
        const categories = new Set(report.catalog.categories.map(row => row.id));
        const plan = selections && prepareBuildIntent(identity, selections, buildPlatformScope(report.catalog, registered, item => item.id));
        const approval = plan && { identity, digest: plan.digest };
        if (plan) report.intent = plan;
        if (signal?.aborted) throw new Error('RUN_STOP_REQUESTED');
        const requestedPlatforms = platformIds?.length ? platformIds
            : [...new Set([...report.catalog.platforms.map(platform => platform.id), ...registered])];
        const input = {
            catalog: report.catalog, registered, identity, platformIds: requestedPlatforms, hiddenOnHost: live.hiddenOnHost,
            unresolved: live.unresolved,
            refreshAndroidForm, androidToolsPending, signal, formChecks,
            configuration: plan && { plan, approval, runId: run.id },
        };
        const callBuilder = async (method, args = []) => {
            if (!plan && method === 'disable-sud-linkage' && registered.includes('openpaas'))
                return builder.preferences.disableAutomaticSudLinkage();
            if (method === 'guard' || plan && method === 'task-state') {
                const current = await readTasks({ allowActive: !!prepared && method === 'task-state' });
                if (prepared && method === 'task-state') assertBuildScope(current);
                else if (!isDeepStrictEqual(baseline.summary, current.summary)) throw new Error('OBSERVATION_TASKS_CHANGED');
                return method === 'guard' ? true
                    : { taskIds: current.taskIds, idle: current.idle, stopRequested: run.signal?.aborted === true };
            }
            if (build && method === 'resolve-build') {
                if (prepared) throw new Error('BUILD_SUBMISSION_ALREADY_PREPARED');
                const [caseId, targets] = args;
                const index = plan.cases.findIndex(testCase => testCase.id === caseId);
                if (index <= lastResolvedIndex) throw new Error('BUILD_CASE_OUT_OF_ORDER');
                const testCase = plan.cases[index];
                const schema = schemas.get(testCase.platform.platformId);
                if (!schema) throw new Error('BUILD_SCHEMA_UNVERIFIED');
                const candidate = resolveBuildTargets(identity, testCase, targets, schema);
                await build.preflight(candidate, registered);
                if (!isDeepStrictEqual(baseline.summary, (await readTasks()).summary)) throw new Error('OBSERVATION_TASKS_CHANGED');
                if (run.signal?.aborted) throw new Error('RUN_STOP_REQUESTED');
                resolved = candidate;
                lastResolvedIndex = index;
                run.onProgress?.({ platformId: candidate.platform.platformId, state: 'configuring' });
                return true;
            }
            if (build && method === 'agc-config-state' && resolved && resolved.id === args[0] && resolved.intent.agcMaterial
                && supportsAgcMaterial(schemas.get(resolved.platform.platformId))) {
                return builder.readAgcConfig(resolved.platform.platformId);
            }
            if (build && method === 'prepare-build') {
                const [caseId] = args;
                if (prepared || resolved?.id !== caseId) throw new Error('BUILD_CASE_OUT_OF_ORDER');
                const output = await build.prepare(resolved, registered);
                if (!isDeepStrictEqual(baseline.summary, (await readTasks()).summary)) throw new Error('OBSERVATION_TASKS_CHANGED');
                if (run.signal?.aborted) throw new Error('RUN_STOP_REQUESTED');
                prepared = output;
                resolved = undefined;
                const { platformId, outputPath } = output;
                (report.preparedBuilds ||= []).push({ caseId, platformId, outputPath, baselineTaskIds: baseline.taskIds });
                return { baselineTaskIds: baseline.taskIds, outputPath };
            }
            if (prepared && method === 'build-receipts') return (await readReceipts()).slice(0, 1);
            if (prepared && method === 'follow-build') return followBuild(args[0]);
            if (resolved && method === 'saved-fields') {
                const [platform, fields] = args;
                const permitted = resolved.operations.map(operation => operation.binding.key)
                    .concat(resolved.requirements.map(requirement => requirement.key));
                if (platform !== resolved.platform.platformId || !fields.every(key => permitted.includes(key))) {
                    throw new Error('OBSERVATION_REQUEST_OUTSIDE_SCOPE');
                }
                const preferences = await builder.preferences.get(platform);
                return Object.fromEntries(fields.map(key => [key, readFieldValue(preferences, key)])
                    .filter(([, fieldValue]) => fieldValue !== undefined));
            }
            if (method === 'read-category') return readCategory();
            if (method === 'open-platform' && registered.includes(args[0])
                && report.catalog.platforms.some(item => item.id === args[0] && item.nativeEntry)) return openPlatform(args[0]);
            if ((method === 'schema' || method === 'form-observation' && !plan) && registered.includes(args[0])) {
                const forPreparation = method === 'form-observation';
                const form = forPreparation && builder.getPlatformFormObservation
                    ? await builder.getPlatformFormObservation(args[0])
                    : { schema: await builder.getPlatformBuildSchema(args[0]) };
                const { schema, runtimeChoices, hasModel, modelOnly } = form;
                if (!schema?.common?.properties || !schema.platformOptions) throw new Error('OBSERVATION_SCHEMA_INVALID');
                const sanitized = publicSchema(schema);
                if (build) schemas.set(args[0], sanitized);
                if (!forPreparation) return sanitized;
                return { schema: sanitized, hasModel, modelOnly, runtimeChoices,
                    selectedCompression: schema.common.properties.mainBundleCompressionType?.builderSelectedChoice };
            }
            if (method === 'category' && categories.has(args[0])) return openCategory(args[0]);
            throw new Error('OBSERVATION_REQUEST_OUTSIDE_SCOPE');
        };
        const adapter = createNavigationAdapter(view.root, input, callBuilder, { waitFor, visibleForm });
        const result = plan
            ? await buildPlan(view.page, input, callBuilder, adapter)
            : await collectObservation(input, callBuilder, adapter);
        Object.assign(report, result);
    } catch (error) {
        report.error = error.message;
        if (error.message === 'RUN_STOP_REQUESTED') report.status = 'stopped';
        if (!baseline && error.message !== 'RUN_STOP_REQUESTED') {
            report.tasks.error = error.message;
            if (error.code === activeQueueCode) report.tasks.idle = false;
        }
    }
    finally {
        if (report.tasks.before) {
            try {
                const current = await readTasks({ allowActive: !!prepared });
                report.tasks.after = current.summary;
                report.tasks.idle = current.idle;
                report.tasks.unchanged = isDeepStrictEqual(report.tasks.before, report.tasks.after);
                if (build) {
                    report.tasks.newNativeIds = [...completed, ...(prepared ? newTasks(current.native.taskRecords) : [])];
                    if (prepared) assertBuildScope(current);
                    if (!prepared && (!current.idle || !isDeepStrictEqual(baseline.summary, current.summary)
                        || !isDeepStrictEqual(completed, report.execution?.cases.filter(row => row.submission?.status === 'submitted')
                            .flatMap(row => caseTasks(row).map(task => task.id)) || []))) throw new Error('BUILD_TASK_FINAL_AUDIT_FAILED');
                } else if (!report.tasks.unchanged) report.status = 'failed';
            } catch (error) { report.tasks.error = error.message; report.status = 'failed'; }
        }
    }
    if (build) report.buildSubmitted = completed.length !== 0 || report.execution?.cases.some(row => row.submission?.status === 'submitted')
        ? true : prepared ? null : false;
    report.finishedAt = new Date().toISOString();
    return report;
}

module.exports = { observeBuilder };
