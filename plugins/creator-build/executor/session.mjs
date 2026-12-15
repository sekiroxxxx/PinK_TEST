import { startCreator, startDashboard } from '../connectors/launcher/index.mjs';
import { canonicalAppPath, normalizePath, sameInstallation } from '../connectors/launcher/host.mjs';
import { assertBuilderIdle } from './index.mjs';
import history from './core/evidence/history-checks.js';

const installationKey = item => JSON.stringify([
    item.launchMode,
    normalizePath(canonicalAppPath(item.creatorPath)),
    item.version,
    normalizePath(item.projectPath),
    item.dashboardPath ? normalizePath(canonicalAppPath(item.dashboardPath)) : undefined,
    item.creationReceiptId,
]);
export const activeQueueReason = 'Builder 队列有在途任务，请在任务结束后重试';

export class CreatorSessions {
    constructor({ direct = startCreator, dashboard = startDashboard, assertIdle = assertBuilderIdle, projectReceipt } = {}) {
        this.startCreator = direct;
        this.startDashboard = dashboard;
        this.assertIdle = assertIdle;
        this.projectReceipt = projectReceipt;
        this.retainedVersions = new Map();
    }

    clearCurrent(forget = false) {
        if (forget) this.retainedVersions.delete(this.retainedKey);
        this.session = undefined;
        this.key = undefined;
        this.retainedKey = undefined;
        this.buildDashboard = undefined;
    }

    useRetained(key, entry) {
        this.session = entry.session;
        this.key = entry.installationKey;
        this.retainedKey = key;
        this.buildDashboard = entry.dashboard;
    }

    retainedKeyFor(installation) {
        const matches = [...this.retainedVersions].filter(([, entry]) =>
            entry.installationKey === installation && entry.session.status().state === 'disconnected');
        return matches.length === 1 ? matches[0][0] : undefined;
    }

    async parkCurrent() {
        if (!this.retainedKey) return false;
        const state = this.session.status().state;
        if (state === 'closed' || state === 'handed-off') this.clearCurrent(true);
        else {
            if (state !== 'disconnected') await this.release();
            this.clearCurrent();
        }
        return true;
    }

    async handoff() {
        if (!this.session || this.session.status().state === 'closed') return;
        try {
            const status = await this.session.handoff();
            if (this.buildDashboard && this.buildDashboard === this.dashboard) this.keepDashboard = true;
            this.clearCurrent(true);
            return status;
        }
        catch (error) {
            // The operator may have closed the editor since the last disconnect.
            if (this.session.status().state !== 'closed') throw error;
        }
    }

    async dashboardFor(path) {
        if (this.uncertain) throw new Error('上一轮现场待确认：' + this.uncertain);
        if (this.dashboard && !sameInstallation(this.dashboardPath, path)) await this.finishDashboard(true);
        if (!this.dashboard) {
            try { this.dashboard = await this.startDashboard({ dashboardPath: path, timeoutMs: 120000 }); }
            catch (error) {
                if (error.outcome === 'unknown') this.uncertain = error.message;
                throw error;
            }
            this.dashboardPath = path;
            this.keepDashboard = false;
        }
        return this.dashboard;
    }

    async finishDashboard(preserve) {
        if (!this.dashboard) return;
        const dashboard = this.dashboard;
        if (!preserve && !this.uncertain && [...this.retainedVersions.values()].some(entry =>
            entry.dashboard === dashboard && entry.session.status().state !== 'closed')) return;
        const detach = preserve || this.keepDashboard || this.uncertain;
        if (detach) await dashboard.disconnect();
        else await dashboard.close();
        this.dashboard = undefined;
        this.dashboardPath = undefined;
        return { pid: dashboard.pid, state: detach ? 'disconnected' : 'closed' };
    }

    async openVersionItem(item, taskId, onStatus) {
        const versionItemId = item.versionItemId;
        const owned = await this.acquire(item, taskId, { targetItemId: versionItemId, onStatus, connectionOnly: true });
        // Transfer the verified handle to this queue, retaining the original process identity for close.
        const scoped = status => ({ ...status, taskId, versionItemId });
        this.clearCurrent(true);
        return {
            status: () => scoped(owned.status()),
            connect: () => owned.connect(),
            disconnect: async () => scoped(await owned.disconnect()),
            handoff: async () => scoped(await owned.handoff()),
            close: async () => scoped(await this.closeOwned(owned)),
        };
    }

    async acquire(target, taskId, {
        targetItemId, requestId, retainWindow = Boolean(targetItemId && requestId), connectionOnly = false, onStatus,
    } = {}) {
        if (this.uncertain) throw new Error('上一轮现场待确认：' + this.uncertain);
        const { platformIds, agcServiceConfigPath, replaceAgcServiceConfig, ...installation } = target;
        let receipt;
        if (target.creationReceiptId !== undefined) {
            if (target.launchMode !== 'dashboard' || !this.projectReceipt)
                throw new Error('工程创建回执需要通过 Dashboard 核对');
            receipt = await this.projectReceipt(target.creationReceiptId, target);
        }
        const key = installationKey(installation);
        // Retention controls what happens after use. An automatic run may still
        // reuse the verified window prepared for this exact version item.
        const retainedKey = connectionOnly || !targetItemId ? this.retainedKeyFor(key) : JSON.stringify([targetItemId, key]);
        const input = { ...installation, taskId, versionItemId: targetItemId || taskId + '.version', timeoutMs: 120000, onStatus };
        const sameTarget = !target.template && this.key === key
            && (!this.retainedKey || this.retainedKey === retainedKey);
        if (!sameTarget) {
            if (!await this.parkCurrent()) {
                if (targetItemId && !connectionOnly) await this.closeCurrent();
                else {
                    await this.handoff();
                    this.clearCurrent(true);
                }
            }
            const retained = !target.template && retainedKey && this.retainedVersions.get(retainedKey);
            if (retained) this.useRetained(retainedKey, retained);
        }
        if (this.session?.status().state === 'handed-off') this.clearCurrent(true);
        if (this.session) {
            onStatus?.({ taskId, versionItemId: targetItemId, requestedVersion: target.version,
                projectPath: target.projectPath, state: 'connecting' });
            try {
                await this.session.connect({ timeoutMs: 120000 });
                onStatus?.({ ...this.session.status(), taskId, versionItemId: targetItemId });
            } catch (error) {
                if (this.session.status().state !== 'closed') throw error;
                this.clearCurrent(true);
            }
        }
        if (!this.session) {
            this.key = key;
            try {
                if (target.launchMode === 'dashboard') {
                    this.buildDashboard = await this.dashboardFor(target.dashboardPath);
                    if (receipt) this.session = await this.buildDashboard.openCreatedProject(input, receipt);
                    else if (target.template) this.session = await this.buildDashboard.openCreatorFromTemplate(input);
                    else this.session = await this.buildDashboard.openCreator(input);
                } else {
                    this.buildDashboard = undefined;
                    this.session = await this.startCreator(input);
                }
                if (connectionOnly) {
                    const status = this.session.status();
                    if (status.taskId !== taskId || status.versionItemId !== targetItemId)
                        throw Object.assign(new Error('接入会话的任务或版本项编号不匹配'), { session: this.session, outcome: 'unknown' });
                }
            } catch (error) {
                this.session = connectionOnly ? undefined : error.session;
                if (error.outcome === 'unknown') this.uncertain = error.message;
                throw error;
            }
        }
        if (retainWindow && !this.retainedKey) {
            this.retainedKey = retainedKey;
            this.retainedVersions.set(retainedKey, {
                targetItemId, installationKey: key, session: this.session, dashboard: this.buildDashboard,
            });
        }
        return this.session;
    }

    async verifyCurrentIdle(owned) {
        try {
            await owned.connect({ timeoutMs: 120000 });
            await this.assertIdle(owned);
        } catch (error) {
            if (owned.status().state === 'closed') return;
            const active = error.code === history.activeQueueCode;
            const reason = active ? activeQueueReason : '无法确认 Builder 队列空闲：' + error.message;
            if (!active) this.uncertain = reason;
            try { await owned.disconnect(); }
            catch (error) {
                this.uncertain = error.message;
                throw Object.assign(error, { outcome: 'unknown' });
            }
            throw Object.assign(new Error(reason, { cause: error }), { outcome: 'unknown' });
        }
    }

    async closeCurrent({ keepRetained = false } = {}) {
        if (keepRetained && await this.parkCurrent()) return;
        if (!this.session) return;
        const status = await this.closeOwned(this.session);
        this.clearCurrent(true);
        return status;
    }

    async closeOwned(owned) {
        if (owned.status().state !== 'closed') await this.verifyCurrentIdle(owned);
        try {
            const current = owned.status();
            if (current.state !== 'connected' && current.state !== 'closed') throw new Error('关闭前失去 Creator 会话');
            const status = current.state === 'closed' ? current : await owned.close();
            if (status.state !== 'closed') throw new Error('未确认本轮拥有的 Creator 已关闭');
            return status;
        } catch (error) {
            this.uncertain = error.message;
            throw Object.assign(error, { outcome: 'unknown' });
        }
    }

    async closeRetainedVersions(finishedVersions, onClosed) {
        for (const [targetItemId, session] of finishedVersions) {
            try {
                const retained = [...this.retainedVersions].find(([, entry]) =>
                    entry.targetItemId === targetItemId && entry.session === session);
                const status = session.status();
                if (status.state === 'handed-off') {
                    if (retained) this.retainedVersions.delete(retained[0]);
                    continue;
                }
                if (!retained) {
                    if (status.state !== 'closed') throw new Error('无法确认本轮 Creator 会话仍归执行器持有');
                    onClosed(targetItemId, status);
                    continue;
                }
                const [key, entry] = retained;
                if (this.retainedKey !== key) {
                    await this.parkCurrent();
                    this.useRetained(key, entry);
                }
                onClosed(targetItemId, await this.closeCurrent());
            } catch (error) {
                throw Object.assign(error, { targetItemId });
            }
        }
    }

    async release(uncertainReason) {
        if (uncertainReason) this.uncertain = uncertainReason;
        try { return await this.session?.disconnect(); }
        catch (error) { this.uncertain = error.message; throw error; }
    }

    async shutdown() {
        try {
            if (this.session) {
                if (this.uncertain) await this.session.disconnect();
                else await this.handoff();
                this.clearCurrent(true);
            }
            for (const [key, entry] of this.retainedVersions) {
                this.useRetained(key, entry);
                if (this.uncertain) await this.session.disconnect();
                else await this.handoff();
                this.clearCurrent(true);
            }
        } catch (error) {
            this.uncertain = error.message;
            throw error;
        } finally { await this.finishDashboard(Boolean(this.uncertain)); }
    }
}
