import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { targetQueue } from './connect-definition.mjs';

const titles = { handoff: '交给 QA', close: '关闭当前 Creator', continue: '继续队列', disconnect: '断开自动化连接', reconnect: '重连并核验身份' };

export function newConnectTask(plan, version) {
    return { id: randomUUID(), pluginId: 'creator-build', pluginVersion: version, chainId: 'connect',
        collectionId: plan.request.collection.id, requestId: plan.request.requestId, title: plan.request.title,
        startedAt: new Date().toISOString(), lifecycle: 'preparing', outcome: 'pending', phase: { id: 'queue', label: '等待接入' },
        targetQueue: structuredClone(targetQueue), requestedTarget: plan.request.target, counts: { total: plan.queue.length, completed: 0 },
        actualTarget: { versionItems: plan.queue.map(item => ({
            versionItemId: item.versionItemId, requestedVersion: item.version, projectPath: item.projectPath, launchMode: item.launchMode,
            state: 'pending', verified: false, cleanupState: 'pending', history: [],
        })) }, errors: [], items: [] };
}

// Only this runner holds the control handle. Archives contain observations, never live commands.
export class ConnectionRun {
    constructor(task, queue, sessions, checkpoint) {
        Object.assign(this, { task, queue, sessions, checkpoint });
        this.requests = new Map();
        this.phase = 'queued';
    }

    publish(id, label) {
        this.task.phase = { id, label };
        this.checkpoint();
    }

    actions() {
        if (this.stopped || !this.row || this.pending) return [];
        let ids = [];
        if (this.phase === 'opening') ids = ['handoff'];
        if (this.phase === 'paused') ids = ['continue'];
        if (this.phase === 'waiting') {
            const status = this.session.status();
            this.observe(this.row, status);
            const connection = status.state === 'disconnected' ? 'reconnect' : 'disconnect';
            ids = [connection, 'handoff', 'close'];
        }
        return ids.map(id => ({ id, title: titles[id], targetId: this.row.versionItemId }));
    }

    action({ requestId, actionId, targetId }) {
        if (typeof requestId !== 'string' || !requestId) throw new Error('缺少动作请求编号');
        const key = JSON.stringify([actionId, targetId]);
        if (this.requests.has(requestId)) {
            if (this.requests.get(requestId) !== key) throw new Error('动作请求编号已用于其他操作');
            return;
        }
        if (!this.actions().some(a => a.id === actionId && a.targetId === targetId))
            throw new Error('当前版本项已变化或动作不可用');
        this.requests.set(requestId, key);
        this.row.history.push({ at: new Date().toISOString(), event: 'action-request', requestId, actionId, targetId });
        this.pending = actionId;
        if (actionId === 'handoff') {
            this.row.handoffRequested = true;
            this.row.cleanupState = 'handoff-requested';
            this.publish('handoff-requested', '已请求 QA 接手，后续版本等待');
        }
        this.wake?.();
    }

    stop() {
        if (this.phase === 'finished' || this.stopped) return;
        this.stopped = true;
        this.task.lifecycle = 'stopping';
        this.publish('stopping', '停止后续派发，等待当前窗口处置');
        this.wake?.();
    }

    async command() {
        if (!this.pending && !this.stopped) await new Promise(resolve => { this.wake = resolve; });
        this.wake = undefined;
        const command = this.pending;
        this.pending = undefined;
        return command;
    }

    observe(row, snapshot) {
        if (row !== this.row || ['paused','settled','finished'].includes(this.phase)
            || snapshot.taskId !== this.task.id || snapshot.versionItemId !== row.versionItemId) return;
        for (const key of ['actualVersion','projectPath','pid','processState','state','stage','reason','template'])
            if (snapshot[key] !== undefined) row[key] = snapshot[key];
        const { at, ...previous } = row.history.at(-1) || {};
        if (isDeepStrictEqual(previous, snapshot)) return;
        row.history.push({ at: new Date().toISOString(), ...snapshot });
        this.checkpoint();
    }

    async processItem(item) {
        const row = this.row;
        this.phase = 'opening';
        this.publish('opening', '正在接入 ' + item.version);
        const session = await this.sessions.openVersionItem(item, this.task.id, snapshot => this.observe(row, snapshot));
        const status = session.status();
        if (status.taskId !== this.task.id || status.versionItemId !== item.versionItemId || status.actualVersion !== item.version
            || status.projectPath !== item.projectPath || status.state !== 'connected')
            throw Object.assign(new Error('返回的会话与本轮版本项不匹配'), { outcome: 'unknown' });
        this.session = session;
        row.verified = true;
        this.observe(row, status);
        let next = this.pending || item.cleanup;
        this.pending = undefined;
        for (;;) {
            if (this.stopped) next = 'handoff';
            if (next === 'wait') {
                this.phase = 'waiting';
                this.publish('waiting', '已核验 ' + item.version + '，等待 QA 操作');
                next = await this.command();
                if (this.stopped) next = 'handoff';
            }
            this.phase = 'handling';
            if (next === 'handoff') row.handoffRequested = true;
            row.cleanupState = next + '-requested';
            this.publish('handling', '正在处置 ' + item.version);
            if (next === 'reconnect') {
                await this.session.connect();
                this.observe(row, this.session.status());
            } else {
                const snapshot = await this.session[next]();
                const expected = { close: 'closed', handoff: 'handed-off', disconnect: 'disconnected' }[next];
                if (snapshot.state !== expected) throw new Error('未确认窗口处置：' + next);
                this.observe(row, snapshot);
            }
            row.cleanupState = row.state;
            if (next === 'close' || next === 'handoff') {
                if (next === 'handoff' && item.launchMode === 'dashboard') this.sessions.keepDashboard = true;
                this.session = undefined;
                this.phase = 'settled';
                return next === 'handoff';
            }
            next = 'wait';
        }
    }

    async run() {
        const task = this.task;
        task.lifecycle = 'running';
        let unknown = false, blocked = false;
        for (const [index, item] of this.queue.entries()) {
            if (this.stopped || unknown) break;
            this.row = task.actualTarget.versionItems[index];
            let pause;
            try { pause = await this.processItem(item); }
            catch (error) {
                const session = this.session || error.session;
                unknown = error.outcome === 'unknown' || Boolean(session && session.status().processState !== 'closed');
                this.row.reason = error.message;
                task.errors.push(item.versionItemId + '：' + error.message);
                const owned = session?.status();
                if (owned?.taskId === task.id && owned.versionItemId === item.versionItemId) {
                    try { this.observe(this.row, await session.disconnect()); }
                    catch (cleanup) { task.errors.push(cleanup.message); unknown = true; }
                }
                this.row.state = unknown ? 'unknown' : 'blocked';
                this.row.cleanupState = unknown ? 'unconfirmed' : 'not-needed';
                if (unknown) this.sessions.uncertain = error.message;
                blocked = true;
                pause = this.row.handoffRequested;
            }
            this.session = undefined;
            this.pending = undefined;
            task.counts.completed++;
            this.checkpoint();
            if (pause && index + 1 < this.queue.length && !this.stopped && !unknown) {
                this.phase = 'paused';
                this.publish('paused', '后续版本等待明确继续');
                await this.command();
            }
        }
        this.phase = 'finished';
        this.row = undefined;
        for (const row of task.actualTarget.versionItems.filter(row => row.state === 'pending')) {
            row.state = 'skipped';
            row.reason = unknown ? '前一项现场待确认' : '本轮已停止';
        }
        try {
            const dashboard = await this.sessions.finishDashboard(unknown);
            if (dashboard) task.actualTarget.dashboard = dashboard;
        } catch (error) {
            unknown = true;
            task.actualTarget.dashboard = { state: 'unknown', reason: error.message };
            task.errors.push(error.message);
            this.sessions.uncertain = error.message;
        }
        task.lifecycle = unknown ? 'unknown' : 'finished';
        task.outcome = unknown ? 'unknown' : this.stopped ? 'stopped' : blocked ? 'blocked' : 'passed';
        task.finishedAt = new Date().toISOString();
        this.publish(task.outcome, { unknown: '现场待确认', stopped: '已停止队列', blocked: '接入存在受阻项', passed: '版本接入完成' }[task.outcome]);
    }
}
