import { randomUUID } from 'node:crypto';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { prepareCases as observeCases } from '../executor/index.mjs';
import { chainId, pluginId, definitionFor, describe, normalizeTarget, preparePreview } from './cases.mjs';
import { WorkbenchSession } from './session.mjs';
import { applyProgress, applyReport, archivedDetail, archivedTask, newTask, writeJson } from './results.mjs';
import { connectChain, connectionPreview } from './connect-definition.mjs';
import { ConnectionRun, newConnectTask } from './connect-run.mjs';
import { executeGroups } from './group-execution.mjs';

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

function actualTarget(sessionStatus) {
    const { actualVersion, projectPath, state, processState, pid } = sessionStatus;
    return { actualVersion, projectPath, state, processState, pid };
}

export function createPlugin(context, { sessions = new WorkbenchSession(), prepare = observeCases } = {}) {
    const previews = new Map(), runs = new Map();
    let busy, shuttingDown = false;
    function claim() {
        if (shuttingDown || busy) throw new Error('Creator 执行器正在准备、执行或收尾');
        busy = {};
        return busy;
    }

    async function prepareDefinitions({ chainId: chain, target: input }) {
        if (chain !== chainId) throw new Error('未知的 Creator 链路');
        const owner = claim();
        owner.done = (async () => {
            let session, result;
            try {
                const target = await normalizeTarget(input);
                session = await sessions.acquire(target, randomUUID());
                const report = await prepare(session, { platformIds: target.platformIds });
                const definitions = report.cases.map(row => definitionFor(row, report.identity));
                const diagnostics = (report.platforms || []).filter(row => row.status !== 'read').map(row => ({
                    targetId: row.id, status: row.status === 'unavailable' ? 'not-applicable' : 'blocked', reason: row.reason || row.status,
                }));
                if (report.error || report.tasks?.error) diagnostics.push({ status: 'unknown', reason: report.error || report.tasks.error });
                if ((!definitions.length || report.status !== 'passed') && !diagnostics.length)
                    diagnostics.push({ status: 'blocked', reason: '未完整取得所选平台的用例定义' });
                result = { status: definitions.length ? (report.status === 'passed' ? 'ready' : 'partial') : 'failed',
                    actualTarget: { ...report.identity, ...actualTarget(session.status()) }, definitions, diagnostics };
            } catch (error) {
                session ||= error.session;
                result = { status: 'failed', definitions: [], diagnostics: [{ status: error.outcome === 'unknown' ? 'unknown' : 'blocked', reason: error.message }] };
            }
            if (session) {
                try {
                    const status = await sessions.release();
                    if (status) result.actualTarget = { ...result.actualTarget, ...actualTarget(status) };
                } catch (error) {
                    result.status = 'failed';
                    result.diagnostics.push({ status: 'unknown', reason: error.message });
                }
            }
            return result;
        })();
        try { return await owner.done; }
        finally { busy = undefined; }
    }

    async function executeRun(state, plan) {
        const { task, directory, abort } = state;
        let report, unsafe, session;
        const artifacts = [];
        let writes = Promise.resolve();
        function checkpoint() {
            const snapshot = structuredClone(task);
            writes = writes.then(() => writeJson(directory, 'task.json', snapshot)).catch(error => {
                const message = '任务进度写入失败：' + error.message;
                if (!task.errors.includes(message)) task.errors.push(message);
            });
        }
        try {
            if (abort.signal.aborted) throw Object.assign(new Error('已停止本轮执行'), { outcome: 'stopped' });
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
                applyReport(task, plan, report);
                if (report.buildSubmitted === null || report.tasks?.error || report.execution?.cases.some(row => row.outcome === 'unknown'))
                    unsafe = task.errors[0] || '本次提交或归属状态不明';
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
            const status = await sessions.release(unsafe);
            if (session && status) task.actualTarget = { ...task.actualTarget, ...actualTarget(status) };
        } catch (error) {
            task.lifecycle = 'unknown';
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
            request: plan.request, preview: plan.preview, task, cases: [...new Map(plan.members.map(row => [row.definition.id, row.definition])).values()],
            logs: [task.phase.label, ...task.errors].join('\n'), artifacts };
        state.record = record;
        let archived = false;
        try { await writeJson(directory, 'record.json', record); archived = true; }
        catch (error) { task.errors.push('归档写入失败：' + error.message); }
        await writeJson(directory, 'task.json', task);
        if (archived) runs.delete(task.id);
    }

    async function runQueue(state, plan, runner) {
        await runner.run();
        await state.writes;
        const { task, directory } = state;
        const record = { kind: 'qa-automation-record', schemaVersion: 1, plugin: { id: pluginId, name: 'Creator 构建测试', version },
            request: plan.request, preview: plan.preview, task, cases: [], logs: [task.phase.label, ...task.errors].join('\n'), artifacts: [] };
        state.record = record;
        await writeJson(directory, 'record.json', record);
        await writeJson(directory, 'task.json', task);
        runs.delete(task.id);
    }

    return {
        async describe() {
            const descriptor = describe(version);
            descriptor.chains.push(structuredClone(connectChain));
            return descriptor;
        },
        prepareCases: prepareDefinitions,
        async setupAction({ chainId: chain, actionId, input }) {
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
            return structuredClone({ task: state.task, ...(state.record && { record: state.record }), ...(state.queue && { actions: state.queue.actions() }),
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
