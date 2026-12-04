'use strict';

const { verifyFrozenPlan } = require('../planning/frozen-plan');
const { assessDispatch } = require('./dispatch-order');
const { caseTasks } = require('./build-receipts');

function taskIds(state) {
    if (!state || typeof state.idle !== 'boolean' || !Array.isArray(state.taskIds)
        || state.taskIds.some(id => typeof id !== 'string' || !id) || new Set(state.taskIds).size !== state.taskIds.length) {
        throw new Error('RUN_TASK_STATE_UNVERIFIED');
    }
    return state.taskIds;
}

async function runFrozenPlan(snapshot, { approval, runId, host, shouldStop = () => false }) {
    const plan = verifyFrozenPlan(snapshot, approval);
    if (typeof runId !== 'string' || !runId) throw new Error('RUN_ID_INVALID');
    const evidence = { formatVersion: 1, planDigest: plan.digest, runId, status: 'running', cases: [] };
    const configurationOnly = plan.mode === 'configuration-only';
    const perform = configurationOnly ? host.configure : host.build;
    const halt = reason => Object.assign(evidence, { status: 'halted', reason });
    let baseline;

    for (const testCase of plan.cases) {
        if (shouldStop()) {
            halt('RUN_STOP_REQUESTED');
            break;
        }
        let before, idsBefore;
        try {
            before = await host.readTaskState();
            idsBefore = taskIds(before);
        } catch {
            halt('RUN_TASK_STATE_UNVERIFIED');
            break;
        }
        baseline ||= idsBefore;
        if (configurationOnly && (idsBefore.length !== baseline.length || idsBefore.some(id => !baseline.includes(id)))) {
            evidence.unexpectedTaskIds = idsBefore.filter(id => !baseline.includes(id));
            halt('RUN_CONFIGURATION_TASK_SET_CHANGED');
            break;
        }
        const options = { caseId: testCase.id, runId, evidence, environmentSafe: before.idle, stopRequested: shouldStop() };
        const decision = assessDispatch(plan, options);
        if (decision.status !== 'ready') {
            halt(decision.reason);
            break;
        }
        if (!configurationOnly && host.beforeBuild) {
            try { await host.beforeBuild(); }
            catch (error) {
                halt(error.code || 'RUN_NAVIGATION_UNVERIFIED');
                break;
            }
        }
        let result;
        try {
            result = await perform.call(host, { identity: plan.identity, testCase, runId, planDigest: plan.digest });
        } catch (error) {
            result = { outcome: 'unknown', submission: { status: configurationOnly ? 'not-submitted' : 'unknown' },
                reason: error.code || error.message };
        }
        const row = { ...result, caseId: testCase.id, platform: testCase.platform };
        if (!['passed', 'failed', 'blocked', 'unknown'].includes(row.outcome)) row.outcome = 'unknown';
        evidence.cases.push(row);
        const ownedTasks = caseTasks(row);
        const confirmedTerminal = (row.outcome === 'passed' || row.outcome === 'failed')
            && row.submission?.status === 'submitted' && row.submission.receipt?.id === row.task?.id
            && row.task?.builderPlatform === testCase.platform.platformId
            && ownedTasks.every(task => typeof task.id === 'string' && task.id && ['success', 'failed'].includes(task.state));
        let after, added;
        try {
            after = await host.readTaskState().catch(error => {
                if (!confirmedTerminal || error.stage !== 'builder-queue-read') throw error;
                return host.readTaskState();
            });
            const idsAfter = taskIds(after);
            added = idsAfter.filter(id => !idsBefore.includes(id));
            if (configurationOnly && (added.length || idsAfter.length !== idsBefore.length)) {
                evidence.unexpectedTaskIds = added;
                row.outcome = 'unknown';
                halt('RUN_CONFIGURATION_TASK_SET_CHANGED');
                break;
            }
        } catch (error) {
            // Losing the queue read does not invalidate a settled task receipt.
            if (!confirmedTerminal || error.stage !== 'builder-queue-read') row.outcome = 'unknown';
            halt('RUN_TASK_STATE_UNVERIFIED');
            break;
        }
        const ownedIds = new Set(ownedTasks.map(task => task?.id));
        if (!configurationOnly && (row.submission?.status === 'submitted'
            ? added.length !== ownedIds.size || added.some(id => !ownedIds.has(id)) || row.task?.builderPlatform !== testCase.platform.platformId
            : added.length)) {
            evidence.unexpectedTaskIds = added;
            row.outcome = 'unknown';
            halt('RUN_SUBMISSION_UNKNOWN');
            break;
        }
        const afterDecision = assessDispatch(plan, { ...options, environmentSafe: after.idle, stopRequested: shouldStop() });
        if (afterDecision.status === 'halted' || !after.idle || afterDecision.reason !== 'RUN_CASE_ALREADY_DISPATCHED') {
            const reason = afterDecision.status === 'halted' ? afterDecision.reason : !after.idle ? 'RUN_ENVIRONMENT_UNSAFE' : 'RUN_EVIDENCE_INVALID';
            if (reason !== 'RUN_STOP_REQUESTED') row.outcome = 'unknown';
            halt(reason);
            break;
        }
    }

    if (evidence.status === 'running') evidence.status = 'finished';
    const recorded = new Set(evidence.cases.map(row => row.caseId));
    for (const { id, platform } of plan.cases) {
        if (!recorded.has(id)) evidence.cases.push({ caseId: id, platform, outcome: 'not-run',
            submission: { status: 'not-submitted' }, reason: evidence.reason });
    }
    const samePlatform = (left, right) => left.categoryId === right.categoryId && left.platformId === right.platformId;
    evidence.cases = plan.scope.flatMap(platform => {
        const rows = evidence.cases.filter(row => samePlatform(row.platform, platform));
        if (rows.length) return rows;
        const diagnostics = plan.diagnostics.filter(row => samePlatform(row.platform, platform));
        return [{ platform, outcome: 'blocked', submission: { status: 'not-submitted' }, diagnostics,
            reason: diagnostics[0]?.reason || 'PLAN_CASE_UNAVAILABLE' }];
    });
    return evidence;
}

module.exports = { runFrozenPlan };
