import { randomUUID } from 'node:crypto';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { prepareCases as observeCases, configureAndroidTools, prepareVersionBuild } from '../executor/index.mjs';
import openPaasGame from '../executor/core/configuration/openpaas-game.js';
import androidApiLevel from '../executor/core/configuration/android-api-level.js';
import history from '../executor/core/evidence/history-checks.js';
import dispatch from '../executor/core/execution/dispatch-order.js';
import { inspectAndroidToolPaths, androidToolsResult } from '../executor/adapters/creator3/android-tools.mjs';
import { androidToolsAction, chainId, pluginId, definitionFor, describe, normalizeTarget, preparePreview } from './cases.mjs';
import { activeQueueReason, CreatorSessions } from '../executor/session.mjs';
import { applyProgress, applyReport, archivedDetail, archivedTask, newTask, writeJson } from './results.mjs';
import { connectChain, connectionPreview } from './connect-definition.mjs';
import { ConnectionRun, newConnectTask } from './connect-run.mjs';
import { executeGroups } from './group-execution.mjs';
import { previewVersions } from './version-preview.mjs';
import { executeVersions } from './version-execution.mjs';
import { projectCreationActions } from './project-creation.mjs';
import { previewAutomaticBuild } from './automatic-build.mjs';

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

function actualTarget(sessionStatus) {
    const { actualVersion, projectPath, state, processState, pid } = sessionStatus;
    return { actualVersion, projectPath, state, processState, pid };
}

export function createPlugin(context, { sessions, prepare = observeCases, prepareVersion = prepareVersionBuild } = {}) {
    const previews = new Map(), runs = new Map();
    let busy, shuttingDown = false;
    function claim() {
        if (shuttingDown || busy) throw new Error('Creator 执行器正在准备、执行或收尾');
        busy = {};
        return busy;
    }
    sessions ??= new CreatorSessions({ projectReceipt: (id, target) => projectCreation.receipt(id, target) });
    const projectCreation = projectCreationActions({
        dataDirectory: context.dataDirectory, sessions,
        async exclusive(action) {
            const owner = claim();
            owner.done = Promise.resolve().then(action);
            try { return await owner.done; } finally { busy = undefined; }
        },
    });

    async function prepareDefinitions({ chainId: chain, target: input, targetItemId, requestId }) {
        if (chain !== chainId) throw new Error('未知的 Creator 链路');
        if ((targetItemId === undefined) !== (requestId === undefined)
            || targetItemId !== undefined && (![targetItemId, requestId].every(id => typeof id === 'string' && /^[a-z\d][\w.-]{0,199}$/i.test(id)) || input?.versionItems))
            throw new Error('多版本准备用例需提供唯一版本项和请求编号');
        const owner = claim();
        owner.done = (async () => {
            let session, result, unsafe, activeQueue;
            try {
                const target = await normalizeTarget(input);
                session = await sessions.acquire(target, randomUUID(), { targetItemId, requestId });
                const report = await prepare(session, { platformIds: target.platformIds });
                const definitions = report.cases.map(row => definitionFor(row, report.identity));
                const platforms = report.platforms || [];
                const gameDiagnostic = platforms.find(row => row.id === 'openpaas' && row.status === 'read')
                    ?.fieldDiagnostics?.find(field => field.key === openPaasGame.gameKey);
                const diagnostics = report.preserveWindow
                    ? [{ status: 'blocked', reason: platforms[0]?.reason || '请先完成当前 Builder 操作' }]
                    : platforms.filter(row => row.status !== 'read').map(row => ({
                        targetId: row.id, status: ['platform-not-registered', 'platform-hidden-on-os'].includes(row.reason)
                            ? 'not-applicable' : 'blocked', reason: row.reason || row.status,
                    }));
                if (gameDiagnostic) diagnostics.push({ targetId: openPaasGame.gameKey, status: 'blocked',
                    reason: openPaasGame.gameDiagnostic(gameDiagnostic.reason) });
                const apiLevels = platforms.filter(row => row.status === 'read').flatMap(row =>
                    (row.fieldDiagnostics || []).filter(field => androidApiLevel.androidApiLevelControlId(field.key)).map(field => ({
                        targetId: row.id + ' / ' + field.key,
                        status: 'blocked', reason: 'Builder 暂未提供可选的 Target API Level（' + field.reason.split('\n')[0] + '）',
                    })));
                diagnostics.push(...apiLevels);
                for (const row of platforms.filter(row => row.status === 'read')) {
                    for (const field of row.fieldDiagnostics || []) {
                        if (!field.required || field.key === openPaasGame.gameKey || androidApiLevel.androidApiLevelControlId(field.key)
                            || ['FIELD_PROTECTED', 'FIELD_ENVIRONMENT_MATERIAL', 'FIELD_HIDDEN', 'FIELD_READONLY'].includes(field.reason)) continue;
                        diagnostics.push({ targetId: row.id + ' / ' + field.key, status: 'blocked',
                            reason: 'Builder 必填项暂不可生成：' + field.title + '（' + field.reason.split('\n')[0] + '）' });
                    }
                }
                activeQueue = report.tasks?.error === history.activeQueueCode && !report.tasks.before;
                const observationIssue = activeQueue ? activeQueueReason : report.error || report.tasks?.error;
                if (observationIssue) diagnostics.push({ status: activeQueue ? 'blocked' : 'unknown', reason: observationIssue });
                unsafe = activeQueue ? activeQueueReason : dispatch.preparationHold(report);
                if ((!definitions.length || report.status !== 'passed') && !diagnostics.length)
                    diagnostics.push({ status: 'blocked', reason: '未完整取得所选平台的用例定义' });
                result = { status: definitions.length ? (report.status === 'passed' && !diagnostics.length ? 'ready' : 'partial') : 'failed',
                    actualTarget: { ...report.identity, ...actualTarget(session.status()) }, definitions, diagnostics };
            } catch (error) {
                session ||= error.session;
                if (error.outcome === 'unknown') unsafe = error.message;
                result = { status: 'failed', definitions: [], diagnostics: [{ status: error.outcome === 'unknown' ? 'unknown' : 'blocked', reason: error.message }] };
            }
            if (session) {
                try {
                    const status = await sessions.release(activeQueue ? undefined : unsafe);
                    if (status) result.actualTarget = { ...result.actualTarget, ...actualTarget(status) };
                } catch (error) {
                    result.status = 'failed';
                    result.diagnostics.push({ status: 'unknown', reason: error.message });
                }
            }
            const holdReason = sessions.uncertain || unsafe;
            return { ...result, ...(targetItemId && { targetItemId, requestId,
                ...(holdReason && { dispatchHold: { reason: holdReason } }) }) };
        })();
        try { return await owner.done; }
        finally { busy = undefined; }
    }

    async function executeRun(state, plan) {
        const { task, directory, abort } = state;
        let report, unsafe, session;
        const artifacts = [];
        let writes = Promise.resolve();
        function checkpoint(required = false) {
            const snapshot = structuredClone(task);
            const write = writes.then(() => writeJson(directory, 'task.json', snapshot));
            writes = write.catch(error => {
                const message = '任务进度写入失败：' + error.message;
                if (!task.errors.includes(message)) task.errors.push(message);
            });
            if (required) return write;
        }
        try {
            if (abort.signal.aborted && !plan.preview.automaticPlan)
                throw Object.assign(new Error('已停止本轮执行'), { outcome: 'stopped' });
            if (plan.targets) {
                await executeVersions(state, plan, sessions, artifacts, checkpoint,
                    plan.preview.automaticPlan && { projectCreation, prepareVersion });
            } else {
                session = await sessions.acquire(plan.target, task.id);
                task.actualTarget = actualTarget(session.status());
                if (abort.signal.aborted) throw Object.assign(new Error('已停止本轮执行'), { outcome: 'stopped' });
                checkpoint();
                if (plan.groups) {
                    unsafe = await executeGroups(state, plan, session, artifacts, checkpoint);
                } else {
                    report = await plan.execute(session, { signal: abort.signal, onProgress(progress) {
                        applyProgress(task, progress);
                        checkpoint();
                    } });
                    task.actualTarget = { ...task.actualTarget, ...report.identity };
                    unsafe = applyReport(task, plan, report);
                }
            }
        } catch (error) {
            unsafe = error.outcome === 'unknown' || session && !['blocked', 'stopped'].includes(error.outcome) ? error.message : undefined;
            task.lifecycle = unsafe ? 'unknown' : 'finished';
            task.outcome = unsafe ? 'unknown' : error.outcome === 'stopped' ? 'stopped' : 'blocked';
            task.phase = { id: task.outcome, label: { unknown: '现场待确认', stopped: '已停止', blocked: '接入受阻' }[task.outcome] };
            task.errors.push(error.message);
            for (const item of [...(task.groups || []), ...task.items].filter(item => ['pending', 'running'].includes(item.status))) {
                item.status = plan.groups && item.status === 'pending' ? 'skipped' : task.outcome;
                item.reason = error.message;
            }
        }
        try {
            const status = !plan.targets && await sessions.release(unsafe);
            if (session && status) task.actualTarget = { ...task.actualTarget, ...actualTarget(status) };
        } catch (error) {
            task.lifecycle = 'unknown';
            task.outcome = 'unknown';
            task.phase = { id: 'cleanup-unknown', label: '会话收尾待确认' };
            task.errors.push(error.message);
        }
        await writes;
        if (report) {
            try {
                await writeJson(directory, 'builder-result.json', report);
                artifacts.push({ id: 'builder-result', title: '原始 Builder 执行记录', kind: 'result', path: 'builder-result.json' });
            } catch (error) {
                artifacts.push({ id: 'builder-result', title: '原始 Builder 执行记录', kind: 'result', error: error.message });
                task.errors.push('原始执行记录写入失败：' + error.message);
                for (const item of task.items) item.evidence = [{ title: 'Builder 执行记录', error: error.message }];
            }
        }
        task.finishedAt = new Date().toISOString();
        const record = { kind: 'qa-automation-record', schemaVersion: 1, plugin: { id: pluginId, name: 'Creator 构建测试', version },
            request: plan.request, preview: plan.preview, task,
            cases: plan.targets ? [] : [...new Map(plan.members.map(row => [row.definition.id, row.definition])).values()],
            logs: [task.phase.label, ...task.errors].join('\n'), artifacts };
        state.record = record;
        let archived = false;
        try { await writeJson(directory, 'record.json', record); archived = true; }
        catch (error) { task.errors.push('归档写入失败：' + error.message); }
        await writeJson(directory, 'task.json', task);
        if (archived) runs.delete(task.id);
    }

    async function runQueue(state, plan, runner) {
        try { await runner.run(); }
        catch (error) { runner.interrupt(error); }
        await state.writes;
        const { task, directory } = state;
        const record = { kind: 'qa-automation-record', schemaVersion: 1, plugin: { id: pluginId, name: 'Creator 构建测试', version },
            request: plan.request, preview: plan.preview, task, cases: [], logs: [task.phase.label, ...task.errors].join('\n'), artifacts: [] };
        state.record = record;
        let archived = false;
        try { await writeJson(directory, 'record.json', record); archived = true; }
        catch (error) {
            task.errors.push('队列归档写入失败：' + error.message);
            record.logs = [task.phase.label, ...task.errors].join('\n');
        }
        await writeJson(directory, 'task.json', task);
        if (archived) runs.delete(task.id);
    }

    return {
        async describe() {
            const descriptor = describe(version);
            descriptor.chains.push(structuredClone(connectChain));
            return descriptor;
        },
        prepareCases: prepareDefinitions,
        async setupAction({ chainId: chain, actionId, input }) {
            if (chain === chainId) {
                if (actionId === 'listProjectTemplates') return projectCreation.listTemplates(input);
                if (actionId === 'createProject') return projectCreation.create(input);
                if (actionId === 'getProjectCreationStatus') return projectCreation.status(input);
            }
            if (chain === chainId && actionId === androidToolsAction) {
                const inspected = await inspectAndroidToolPaths(input);
                if (!inspected.requested.length) return androidToolsResult(inspected.rejected);
                const owner = claim();
                owner.done = (async () => {
                    const target = await normalizeTarget(input);
                    try {
                        const session = await sessions.acquire(target, randomUUID());
                        return await configureAndroidTools(session, input, inspected);
                    } finally { await sessions.release(); }
                })();
                try { return await owner.done; } finally { busy = undefined; }
            }
            if (chain !== 'connect' || !['listCreators','addCreator'].includes(actionId)) throw new Error('未知的接入准备操作');
            const absolute = value => typeof value === 'string' && isAbsolute(value);
            if (!absolute(input?.dashboardPath) || actionId === 'addCreator' && !absolute(input?.creatorPath))
                throw new Error('请填写完整安装路径');
            const owner = claim();
            owner.done = (async () => {
                const path = await realpath(input.dashboardPath);
                const dashboard = await sessions.dashboardFor(path);
                const rows = actionId === 'listCreators' ? await dashboard.listCreators() : [await dashboard.addCreator(input.creatorPath)];
                return { message: actionId === 'listCreators' ? 'Dashboard 已返回安装列表' : '已核对安装登记',
                    items: rows.map(row => ({ title: row.version + ' · ' + row.appPath + (row.ready ? '' : '（未就绪）'),
                        values: { creatorPath: row.appPath, version: row.version, dashboardPath: path, launchMode: 'dashboard' } })) };
            })();
            try { return await owner.done; } finally { busy = undefined; }
        },
        async preview(input) {
            const request = structuredClone(input);
            if (request.chainId === 'connect') {
                const plan = await connectionPreview(request);
                if (plan.preview.canStart) previews.set(plan.preview.id, plan);
                return structuredClone(plan.preview);
            }
            if (request.target.buildMode === 'automatic') {
                const plan = await previewAutomaticBuild(request, projectCreation);
                if (plan.preview.canStart) previews.set(plan.preview.id, plan);
                return structuredClone(plan.preview);
            }
            if (request.target.versionItems !== undefined) {
                const plan = await previewVersions(request);
                if (plan.preview.canStart) previews.set(plan.preview.id, plan);
                return structuredClone(plan.preview);
            }
            let target;
            try { target = await normalizeTarget(request.target); }
            catch (error) {
                return { id: randomUUID(), requestId: request.requestId, pluginId, chainId, title: request.title, canStart: false,
                    reason: error.message, selectedCount: request.collection.groups?.reduce((n, g) => n + g.members.length, 0) ?? request.collection.cases.length,
                    resolvedCount: 0, plannedSubmissions: 0, items: [], ...(request.collection.groups && { groups: request.collection.groups.map(g => ({
                        groupId: g.groupId, title: g.title, status: 'blocked', reason: error.message, plannedSubmissions: 0,
                    })) }) };
            }
            const plan = preparePreview(request, target);
            if (plan.preview.canStart) previews.set(plan.preview.id, plan);
            return structuredClone(plan.preview);
        },
        async start(id) {
            const plan = previews.get(id);
            if (!plan) throw new Error('预览已失效，请重新预览');
            const owner = claim();
            previews.delete(id);
            const task = plan.queue ? newConnectTask(plan, version) : newTask(plan, version);
            const state = { task, directory: join(context.outputDirectory, task.id), abort: new AbortController() };
            runs.set(task.id, state);
            owner.abort = state.abort;
            if (plan.queue) {
                state.queue = new ConnectionRun(task, plan.queue, sessions, () => {
                    task.actualTarget.queueCheckpoint = {
                        at: new Date().toISOString(), phase: task.phase,
                        versionItemId: state.queue.row?.versionItemId,
                    };
                    const snapshot = structuredClone(task);
                    state.writes = state.writes.then(() => writeJson(state.directory, 'task.json', snapshot)).catch(error => {
                        if (!task.errors.includes(error.message)) task.errors.push(error.message);
                    });
                });
                owner.stopQueue = () => state.queue.stop();
            }
            const initial = structuredClone(task);
            const registered = writeJson(state.directory, 'task.json', initial);
            if (plan.queue) state.writes = registered;
            owner.done = registered.then(() => state.queue ? runQueue(state, plan, state.queue) : executeRun(state, plan)).catch(error => {
                task.errors.push(error.message);
                if (!task.finishedAt) {
                    task.lifecycle = 'unknown'; task.outcome = 'unknown';
                    task.phase = { id: 'unknown', label: '执行状态待确认' };
                }
            }).finally(() => { busy = undefined; });
            try { await registered; }
            catch (error) { runs.delete(task.id); throw error; }
            return initial;
        },
        async detail(id) {
            const state = runs.get(id);
            if (!state) return archivedDetail(context.outputDirectory, id);
            return structuredClone({ task: state.task, ...(state.record && { record: state.record }),
                ...(state.queue && !state.record && { actions: state.queue.actions() }),
                logs: [state.task.phase.label, ...state.task.errors].join('\n') });
        },
        async taskAction(id, request) {
            const queue = runs.get(id)?.queue;
            if (!queue) throw new Error('任务已结束或当前执行器没有该任务的控制权');
            queue.action(request);
        },
        async list() {
            const tasks = [...runs.values()].map(state => structuredClone(state.task));
            const entries = await readdir(context.outputDirectory, { withFileTypes: true }).catch(error => {
                if (error.code !== 'ENOENT') throw error;
                return [];
            });
            for (const entry of entries) {
                if (!entry.isDirectory() || runs.has(entry.name) || !/^[a-f\d-]{36}$/.test(entry.name)) continue;
                try { tasks.push(await archivedTask(context.outputDirectory, entry.name)); }
                catch (error) { if (error.code !== 'ENOENT') throw error; }
            }
            return tasks;
        },
        async stop(id) {
            const state = runs.get(id);
            if (!state) {
                if ((await archivedTask(context.outputDirectory, id)).lifecycle === 'finished') return;
                throw new Error('此任务已脱离当前执行器');
            }
            if (!['preparing', 'running', 'stopping'].includes(state.task.lifecycle)) return;
            if (state.queue) { state.queue.stop(); return; }
            state.abort.abort();
            state.task.lifecycle = 'stopping';
            state.task.phase = { id: 'stopping', label: '等待当前版本安全收尾' };
        },
        async shutdown() {
            shuttingDown = true;
            previews.clear();
            busy?.abort?.abort();
            busy?.stopQueue?.();
            await busy?.done;
            await sessions.shutdown();
        },
    };
}
