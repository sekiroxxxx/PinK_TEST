'use strict';

const { caseTasks } = require('./build-receipts');

const settled = ['passed', 'failed', 'blocked'];
const outcomes = [...settled, 'running', 'not-run', 'unknown'];
const submissions = ['not-submitted', 'submitted', 'unknown'];

function preparationHold(report) {
    if (report.holdReason) return report.holdReason;
    if (report.tasks?.error) return report.tasks.error;
    if (report.tasks?.idle === false) return 'Builder 队列尚未空闲';
    if (report.tasks?.unchanged === false || report.buildSubmitted !== false)
        return 'Builder 准备期间的任务状态待确认';
    if (report.restoration?.status === 'failed') return report.restoration.reason || 'Builder 界面收尾待确认';
}

function executionHold(report) {
    if (report.tasks?.error) return report.tasks.error;
    const unknown = report.execution?.cases?.find(row => row.outcome === 'unknown' || row.submission?.status === 'unknown');
    if (unknown || report.buildSubmitted === null)
        return unknown?.reason || report.execution?.reason || '本次提交或归属状态不明';
    if (report.tasks?.idle === false) return 'Builder 队列尚未空闲';
    if (report.execution?.status === 'halted' && report.execution.reason !== 'RUN_STOP_REQUESTED')
        return report.execution.reason || '执行现场待确认';
}

function assessDispatch(plan, { caseId, runId, evidence, environmentSafe, stopRequested }) {
    const reject = (status, reason, details) => ({ status, reason, caseId, ...details });
    const declared = new Set(plan.cases.map(testCase => testCase.id));
    if (!declared.has(caseId)) return reject('blocked', 'PLAN_CASE_OUTSIDE_SCOPE');
    if (typeof runId !== 'string' || !runId || evidence?.formatVersion !== 1 || evidence.runId !== runId
        || evidence.planDigest !== plan.digest || !['running', 'halted', 'finished'].includes(evidence.status)
        || !Array.isArray(evidence.cases)) return reject('halted', 'RUN_EVIDENCE_MISMATCH');
    const byCase = new Map(), tasks = new Set();
    for (const row of evidence.cases) {
        if (!row || !declared.has(row.caseId) || byCase.has(row.caseId) || !outcomes.includes(row.outcome)
            || !submissions.includes(row.submission?.status)
            || row.linkedTasks !== undefined && (!Array.isArray(row.linkedTasks) || !row.task)) {
            return reject('halted', 'RUN_EVIDENCE_INVALID', { evidenceCaseId: row?.caseId });
        }
        byCase.set(row.caseId, row);
        for (const task of caseTasks(row)) {
            if (typeof task?.id !== 'string' || !task.id || tasks.has(task.id) || row.submission.status === 'not-submitted') {
                return reject('halted', 'RUN_EVIDENCE_INVALID', { evidenceCaseId: row.caseId });
            }
            tasks.add(task.id);
        }
    }
    if (plan.mode === 'configuration-only' && (evidence.unexpectedTaskIds?.length
        || evidence.cases.some(row => row.submission.status === 'submitted'))) {
        return reject('halted', 'RUN_CONFIGURATION_MODE_SUBMITTED');
    }
    const unknown = evidence.cases.find(row => row.submission.status === 'unknown');
    if (unknown) return reject('halted', 'RUN_SUBMISSION_UNKNOWN', { evidenceCaseId: unknown.caseId });
    const pendingTerminal = evidence.cases.find(row => row.submission.status === 'submitted' && row.outcome !== 'running'
        && (!row.task || caseTasks(row).some(task => !['success', 'failed'].includes(task.state))));
    if (pendingTerminal) return reject('halted', 'RUN_TASK_TERMINAL_UNKNOWN', { evidenceCaseId: pendingTerminal.caseId });
    const unsettled = evidence.cases.find(row => row.outcome === 'unknown');
    if (unsettled) return reject('halted', 'RUN_CASE_STATE_UNCONFIRMED', { evidenceCaseId: unsettled.caseId });
    const invalidBuild = plan.mode === 'build' && evidence.cases.find(row => row.outcome === 'passed'
        && (row.submission.status !== 'submitted' || row.task?.state !== 'success'));
    if (invalidBuild) return reject('halted', 'RUN_EVIDENCE_INVALID', { evidenceCaseId: invalidBuild.caseId });
    if (evidence.status === 'halted') return reject('halted', 'RUN_HALTED');
    if (evidence.status === 'finished') return reject('blocked', 'RUN_FINISHED');
    if (stopRequested === true) return reject('halted', 'RUN_STOP_REQUESTED');
    if (environmentSafe !== true) return reject('blocked', 'RUN_ENVIRONMENT_UNSAFE');
    const current = byCase.get(caseId);
    if (current && (current.outcome !== 'not-run' || current.submission.status !== 'not-submitted' || current.task)) {
        return reject('blocked', 'RUN_CASE_ALREADY_DISPATCHED');
    }
    const active = evidence.cases.find(row => row.outcome === 'running');
    if (active) return reject('waiting', 'RUN_CASE_ACTIVE', { evidenceCaseId: active.caseId });
    const next = plan.cases.find(testCase => !settled.includes(byCase.get(testCase.id)?.outcome));
    if (next.id !== caseId) return reject('waiting', 'RUN_CASE_OUT_OF_ORDER', { nextCaseId: next.id });
    return { status: 'ready', caseId };
}

module.exports = { assessDispatch, preparationHold, executionHold };
