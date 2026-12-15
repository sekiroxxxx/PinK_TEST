import { executeGroups } from './group-execution.mjs';
import { registerAutomaticDiscovery, resolveAutomaticTarget } from './automatic-build.mjs';
import { samePath } from '../connectors/launcher/host.mjs';

function placeResult(row, status) {
    if (!status) return;
    for (const key of ['actualVersion', 'projectPath', 'pid', 'processState']) {
        if (status[key] !== undefined) row[key] = status[key];
    }
    if (status.state !== undefined) row.sessionState = status.state;
}

function markPending(rows, reason) {
    for (const row of rows) {
        if (row.status === 'pending') Object.assign(row, { status: 'skipped', reason });
    }
}

export async function executeVersions(state, plan, sessions, artifacts, checkpoint, automatic) {
    const { task, abort } = state;
    const finishedVersions = new Map();
    let unsafe = automatic && sessions.uncertain;
    for (const item of plan.targets) {
        if (abort.signal.aborted || unsafe) break;
        const { targetItemId } = item;
        const row = task.actualTarget.versionItems.find(row => row.versionItemId === targetItemId);
        let groups = task.groups.filter(group => group.targetItemId === targetItemId);
        let items = task.items.filter(member => member.targetItemId === targetItemId);
        const before = task.counts.completed;
        let session;
        row.state = 'opening';
        if (automatic) row.status = 'running';
        task.phase = { id: 'connecting', label: '接入 Creator ' + item.target.version };
        checkpoint();
        try {
            let target = item.target, execution = item;
            if (automatic && item.project.source === 'template') {
                task.phase = { id: 'creating-project', label: '创建 Creator ' + target.version + ' 工程' };
                await sessions.closeCurrent({ keepRetained: true });
                if (!abort.signal.aborted) target = await resolveAutomaticTarget(item, row, automatic.projectCreation, checkpoint, abort.signal);
            }
            if (automatic && abort.signal.aborted)
                throw Object.assign(new Error('已停止后续派发'), { outcome: 'stopped' });
            task.phase = { id: 'connecting', label: '接入 Creator ' + target.version };
            session = await sessions.acquire(target, task.id, { targetItemId, retainWindow: !automatic });
            const status = session.status();
            if (status.state !== 'connected' || status.actualVersion !== target.version || !samePath(status.projectPath, target.projectPath)) {
                if (automatic) {
                    row.observedProjectPath = status.projectPath;
                    row.actualVersion = status.actualVersion;
                }
                throw Object.assign(new Error('构建会话与版本项身份不一致'), { outcome: 'unknown' });
            }
            placeResult(row, status);
            const confirmedPath = automatic && (item.project.expectedProjectPath ?? item.project.projectPath);
            if (confirmedPath) Object.assign(row, { projectPath: confirmedPath, canonicalProjectPath: status.projectPath });
            row.verified = true;
            row.state = 'running';
            task.lifecycle = abort.signal.aborted ? 'stopping' : 'running';
            if (automatic) task.phase = { id: 'discovering', label: '发现 Creator ' + target.version + ' 的 Builder 平台' };
            checkpoint();
            if (automatic) {
                const prepared = await automatic.prepareVersion(session, { targetItemId, expectedTarget: target, signal: abort.signal });
                if (prepared.holdReason) sessions.uncertain = prepared.holdReason;
                if (prepared.preserveWindow) row.preserveWindow = true;
                const registered = await registerAutomaticDiscovery(state, item, prepared, checkpoint);
                ({ groupResults: groups, itemResults: items } = registered);
                if (prepared.holdReason) throw Object.assign(new Error(prepared.holdReason), { outcome: 'unknown' });
                execution = { ...item, target, groups: registered.groups };
            }
            const scopedTask = { ...task, items, groups, counts: { total: items.length, completed: 0 },
                actualTarget: row, outcome: 'pending' };
            function updateRow() {
                Object.assign(row, scopedTask.actualTarget);
                if (confirmedPath) row.projectPath = confirmedPath;
                task.counts.completed = before + scopedTask.counts.completed;
                if (!abort.signal.aborted && scopedTask.lifecycle === 'running') task.phase = scopedTask.phase;
                checkpoint();
            }
            unsafe = await executeGroups({ ...state, task: scopedTask }, execution, session, artifacts, updateRow);
            updateRow();
            row.outcome = scopedTask.outcome;
            if (automatic && row.outcome === 'passed') {
                const discovery = task.discoveries.find(row => row.targetItemId === targetItemId);
                if (!groups.length || discovery.status !== 'complete' || discovery.platforms.some(platform =>
                    platform.status && platform.status !== 'not-applicable')) {
                    row.outcome = 'blocked';
                    row.reason = discovery.reason || '本版有平台受阻或没有可运行的构建组合';
                }
            }
            row.state = unsafe ? 'unknown' : 'finished';
            if (unsafe) row.reason = unsafe;
        } catch (error) {
            session ||= error.session;
            const sessionStatus = session?.status();
            const knownClosed = error.outcome === 'blocked' && sessionStatus?.state === 'closed'
                && sessionStatus.processState === 'closed';
            const beforeDispatch = error.stage === 'builder-startup' && ['blocked', 'stopped'].includes(error.outcome);
            unsafe = sessions.uncertain || (error.outcome === 'unknown' || (session && !knownClosed && !beforeDispatch)
                ? error.message : undefined);
            row.state = unsafe ? 'unknown' : error.outcome === 'stopped' ? 'stopped' : 'blocked';
            row.outcome = row.state;
            row.reason = error.message;
            if (row.outcome !== 'stopped') task.errors.push(targetItemId + '：' + error.message);
            for (const result of [...groups, ...items]) {
                if (result.status === 'running' || result.status === 'pending') {
                    const status = result.status === 'running' && row.outcome !== 'stopped' ? row.outcome
                        : unsafe || row.outcome === 'stopped' ? 'skipped' : 'blocked';
                    Object.assign(result, { status, reason: error.message });
                }
            }
        }
        if (session) {
            const preserving = Boolean(unsafe);
            if (automatic && !preserving && !row.preserveWindow && !abort.signal.aborted) {
                row.cleanupState = 'closing';
                task.phase = { id: 'closing-creator', label: '回收 Creator ' + item.target.version + ' 窗口' };
                checkpoint();
            }
            try {
                const status = unsafe || !automatic ? await sessions.release(unsafe)
                    : row.preserveWindow ? await sessions.handoff() : await sessions.closeCurrent();
                if (!automatic) placeResult(row, status);
                else if (status) {
                    row.sessionState = status.state;
                    row.processState = status.processState;
                    row.pid ??= status.pid;
                }
                row.cleanupState = status?.state || 'not-needed';
                if (!automatic && !unsafe && row.verified && !row.preserveWindow) finishedVersions.set(targetItemId, session);
            } catch (error) {
                unsafe = error.message;
                Object.assign(row, { state: 'unknown', outcome: 'unknown', cleanupState: 'unconfirmed', reason: error.message });
                task.errors.push(targetItemId + '：' + error.message);
                if (automatic && !preserving) {
                    try {
                        const status = await sessions.release(unsafe);
                        if (status) row.sessionState = status.state;
                    } catch (detachError) {
                        task.errors.push(targetItemId + '：Creator 会话断开待确认：' + detachError.message);
                    }
                }
            }
        }
        if (automatic) {
            row.status = row.outcome;
            const discovery = task.discoveries.find(row => row.targetItemId === targetItemId);
            if (discovery.status === 'pending') discovery.reason = row.reason || '未进入 Builder 平台发现';
            if (unsafe) sessions.uncertain = unsafe;
        }
        checkpoint();
    }
    if (!automatic && !unsafe && finishedVersions.size) {
        try {
            await sessions.closeRetainedVersions(finishedVersions, (targetItemId, status) => {
                const row = task.actualTarget.versionItems.find(row => row.versionItemId === targetItemId);
                placeResult(row, status);
                row.cleanupState = status?.state || 'not-needed';
                checkpoint();
            });
        } catch (error) {
            unsafe = error.message;
            sessions.uncertain = unsafe;
            const row = task.actualTarget.versionItems.find(row => row.versionItemId === error.targetItemId);
            if (row) Object.assign(row, { state: 'unknown', outcome: 'unknown', cleanupState: 'unconfirmed', reason: unsafe });
            task.errors.push(unsafe);
        }
    }
    const stopReason = unsafe || '已停止后续派发';
    markPending([...task.groups, ...task.items], stopReason);
    for (const row of task.actualTarget.versionItems) {
        if (row.state === 'pending') Object.assign(row, { state: 'skipped', outcome: 'skipped', reason: stopReason,
            ...(automatic && { status: 'skipped' }) });
    }
    if (automatic) for (const row of task.discoveries) {
        if (row.status === 'pending') row.reason ||= stopReason;
    }
    try {
        const dashboard = await sessions.finishDashboard(Boolean(unsafe));
        if (dashboard) task.actualTarget.dashboard = dashboard;
    } catch (error) {
        unsafe = error.message;
        sessions.uncertain = unsafe;
        task.errors.push(error.message);
    }
    const states = automatic ? task.actualTarget.versionItems.map(row => row.outcome) : task.groups.map(group => group.status);
    task.outcome = unsafe || states.includes('unknown') ? 'unknown' : abort.signal.aborted ? 'stopped'
        : states.includes('failed') ? 'failed' : states.every(state => state === 'passed') ? 'passed' : 'blocked';
    task.lifecycle = task.outcome === 'unknown' ? 'unknown' : 'finished';
    task.phase = { id: task.outcome, label: unsafe ? '现场待确认' : abort.signal.aborted ? '已停止后续派发' : '版本队列执行结束' };
}
