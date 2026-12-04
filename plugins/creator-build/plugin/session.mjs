import { startCreator, startDashboard } from '../connectors/launcher/index.mjs';

const installationKey = item => JSON.stringify([item.launchMode, item.creatorPath, item.version, item.projectPath, item.dashboardPath]);

export class WorkbenchSession {
    constructor({ direct = startCreator, dashboard = startDashboard } = {}) {
        this.startCreator = direct;
        this.startDashboard = dashboard;
    }

    async handoff() {
        if (!this.session || this.session.status().state === 'closed') return;
        try {
            await this.session.handoff();
            if (this.buildDashboard && this.buildDashboard === this.dashboard) this.keepDashboard = true;
        }
        catch (error) {
            // The operator may have closed the editor since the last disconnect.
            if (this.session.status().state !== 'closed') throw error;
        }
    }

    async dashboardFor(path) {
        if (this.uncertain) throw new Error('上一轮现场待确认：' + this.uncertain);
        if (this.dashboard && this.dashboardPath !== path) await this.finishDashboard(true);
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
        const detach = preserve || this.keepDashboard || this.uncertain;
        if (detach) await dashboard.disconnect();
        else await dashboard.close();
        this.dashboard = undefined;
        this.dashboardPath = undefined;
        return { pid: dashboard.pid, state: detach ? 'disconnected' : 'closed' };
    }

    async openVersionItem(item, taskId, onStatus) {
        if (this.uncertain) throw new Error('上一轮现场待确认：' + this.uncertain);
        // Only a session still owned by this plugin can move from preparation into a queue item.
        // Re-probe it before associating the live facts with the new task and version item.
        if (!item.template && this.session && this.key === installationKey(item) && this.session.status().state === 'disconnected') {
            const owned = this.session;
            const scoped = status => ({ ...status, taskId, versionItemId: item.versionItemId });
            onStatus({ taskId, versionItemId: item.versionItemId, requestedVersion: item.version, projectPath: item.projectPath, state: 'connecting' });
            try {
                await owned.connect({ timeoutMs: 120000 });
                const session = { status: () => scoped(owned.status()), connect: () => owned.connect() };
                for (const method of ['disconnect','close','handoff']) session[method] = async () => scoped(await owned[method]());
                this.session = undefined;
                this.buildDashboard = undefined;
                onStatus(session.status());
                return session;
            } catch (error) {
                if (owned.status().state !== 'closed') throw error;
            }
        }
        await this.handoff();
        this.session = undefined;
        this.buildDashboard = undefined;
        const input = { ...item, taskId, onStatus, timeoutMs: 120000 };
        if (item.launchMode === 'direct') return this.startCreator(input);
        const dashboard = await this.dashboardFor(item.dashboardPath);
        return item.template ? dashboard.openCreatorFromTemplate(input) : dashboard.openCreator(input);
    }

    async acquire(target, taskId) {
        if (this.uncertain) throw new Error('上一轮现场待确认：' + this.uncertain);
        const { platformIds, ...installation } = target;
        const key = installationKey(installation);
        if (this.session && this.key === key) {
            try { return await this.session.connect({ timeoutMs: 120000 }); }
            catch (error) {
                if (this.session.status().state !== 'closed') throw error;
            }
        }
        await this.handoff();
        this.session = undefined;
        this.key = key;
        const input = { ...installation, taskId, versionItemId: taskId + '.version', timeoutMs: 120000 };
        try {
            if (target.launchMode === 'dashboard') {
                this.buildDashboard = await this.dashboardFor(target.dashboardPath);
                this.session = await this.buildDashboard.openCreator(input);
            } else {
                this.buildDashboard = undefined;
                this.session = await this.startCreator(input);
            }
            return this.session;
        } catch (error) {
            this.session = error.session;
            if (error.outcome === 'unknown') this.uncertain = error.message;
            throw error;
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
            }
        } catch (error) {
            this.uncertain = error.message;
            throw error;
        } finally { await this.finishDashboard(Boolean(this.uncertain)); }
    }
}
