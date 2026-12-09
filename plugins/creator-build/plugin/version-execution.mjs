import { executeGroups } from './group-execution.mjs';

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

export async function executeVersions(state, plan, sessions, artifacts, checkpoint) {
    const { task, abort } = state;
    let unsafe;
    for (const item of plan.targets) {
        if (abort.signal.aborted || unsafe) break;
        const { targetItemId } = item;
        const row = task.actualTarget.versionItems.find(row => row.versionItemId === targetItemId);
        const groups = task.groups.filter(group => group.targetItemId === targetItemId);
        const items = task.items.filter(member => member.targetItemId === targetItemId);
        const before = task.counts.completed;
        const scopedTask = { ...task, items, groups, counts: { total: items.length, completed: 0 },
            actualTarget: row, outcome: 'pending' };
        let session;
        row.state = 'opening';
        task.phase = { id: 'connecting', label: '接入 Creator ' + item.target.version };
        checkpoint();
        try {
            session = await sessions.acquire(item.target, task.id, { targetItemId });
            const status = session.status();
            if (status.state !== 'connected' || status.actualVersion !== item.target.version || status.projectPath !== item.target.projectPath) {
                throw Object.assign(new Error('构建会话与版本项身份不一致'), { outcome: 'unknown' });
            }
            placeResult(row, status);
            row.verified = true;
            row.state = 'running';
            task.lifecycle = abort.signal.aborted ? 'stopping' : 'running';
            checkpoint();
            unsafe = await executeGroups({ ...state, task: scopedTask }, item, session, artifacts, () => {
                Object.assign(row, scopedTask.actualTarget);
                task.counts.completed = before + scopedTask.counts.completed;
                if (!abort.signal.aborted && scopedTask.lifecycle === 'running') task.phase = scopedTask.phase;
                checkpoint();
            });
            Object.assign(row, scopedTask.actualTarget);
            row.outcome = scopedTask.outcome;
            row.state = unsafe ? 'unknown' : 'finished';
            if (unsafe) row.reason = unsafe;
        } catch (error) {
            unsafe = error.outcome === 'unknown' || sessions.uncertain || session ? error.message : undefined;
            row.state = unsafe ? 'unknown' : 'blocked';
            row.outcome = row.state;
            row.reason = error.message;
            task.errors.push(targetItemId + '：' + error.message);
            for (const result of [...groups, ...items]) {
                if (result.status === 'running' || result.status === 'pending') {
                    const status = result.status === 'running' ? row.outcome : unsafe ? 'skipped' : 'blocked';
                    Object.assign(result, { status, reason: error.message });
                }
            }
        }
        if (session) {
            try {
                const status = unsafe ? await sessions.release(unsafe) : await sessions.closeCurrent();
                placeResult(row, status);
                row.cleanupState = status?.state || 'not-needed';
            } catch (error) {
                unsafe = error.message;
                Object.assign(row, { state: 'unknown', outcome: 'unknown', cleanupState: 'unconfirmed', reason: error.message });
                task.errors.push(targetItemId + '：' + error.message);
            }
        }
        checkpoint();
    }
    const stopReason = unsafe || '已停止后续派发';
    markPending([...task.groups, ...task.items], stopReason);
    for (const row of task.actualTarget.versionItems) {
        if (row.state === 'pending') Object.assign(row, { state: 'skipped', outcome: 'skipped', reason: stopReason });
    }
    try {
        const dashboard = await sessions.finishDashboard(Boolean(unsafe));
        if (dashboard) task.actualTarget.dashboard = dashboard;
    } catch (error) {
        unsafe = error.message;
        sessions.uncertain = unsafe;
        task.errors.push(error.message);
    }
    const states = task.groups.map(group => group.status);
    task.outcome = unsafe || states.includes('unknown') ? 'unknown' : abort.signal.aborted ? 'stopped'
        : states.includes('failed') ? 'failed' : states.every(state => state === 'passed') ? 'passed' : 'blocked';
    task.lifecycle = task.outcome === 'unknown' ? 'unknown' : 'finished';
    task.phase = { id: task.outcome, label: unsafe ? '现场待确认' : abort.signal.aborted ? '已停止后续派发' : '版本队列执行结束' };
}
