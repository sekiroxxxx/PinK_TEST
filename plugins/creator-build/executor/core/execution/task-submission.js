'use strict';

const { readUiDiagnostics } = require('./ui-diagnostics');
const { serializeError } = require('./case-errors');

// Observe the result of the caller's single click. This never submits or retries
// an action, and visible messages never stand in for a task receipt.
async function waitForSubmittedTask({ read, before, idOf, timeoutMessage, page, privateLabels,
    timeoutMs = 15000, now = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
    const ids = new Set(before.map(idOf));
    let observed;
    const deadline = now() + timeoutMs;
    try {
        do {
            observed = await read();
            if (!Array.isArray(observed) || observed.some(task => typeof idOf(task) !== 'string' || !idOf(task))
                || new Set(observed.map(idOf)).size !== observed.length) {
                throw Object.assign(new Error('SUBMISSION_TASK_SET_INVALID'), { code: 'SUBMISSION_TASK_SET_INVALID' });
            }
            const added = observed.filter(task => !ids.has(idOf(task)));
            if (added.length > 1) throw Object.assign(new Error('SUBMISSION_TASK_SET_AMBIGUOUS'), { code: 'SUBMISSION_TASK_SET_AMBIGUOUS' });
            if (added.length === 1) return added[0];
            await pause(150);
        } while (now() < deadline);
        throw new Error(timeoutMessage);
    } catch (error) {
        // Include value-free task identities and the current visible
        // notices in the ordinary error/report path for both hosts.
        const submission = { state: 'unknown', baselineTaskIds: [...ids],
            observedTaskIds: Array.isArray(observed) ? observed.map(idOf) : undefined, observedAt: now() };
        try { submission.ui = await readUiDiagnostics(page, privateLabels); }
        catch (captureError) { submission.ui = { status: 'unavailable', error: serializeError(captureError) }; }
        error.details = { ...error.details, submission };
        throw error;
    }
}

async function followSubmittedTask({ id, read, onReceipt, now = Date.now, confirmationMs = 15000,
    pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
    let retriedQueueRead = false;
    let confirmationDeadline;
    for (;;) {
        let snapshot;
        try { snapshot = await read(id); }
        catch (error) {
            if (retriedQueueRead || error.stage !== 'builder-queue-read') throw error;
            retriedQueueRead = true;
            await pause(1000);
            continue;
        }
        const { task, linkedTasks = [], settled } = snapshot;
        if (task?.id !== id) throw Object.assign(new Error('BUILD_TASK_SCOPE_MISMATCH'), { code: 'BUILD_TASK_SCOPE_MISMATCH' });
        onReceipt(task, linkedTasks);
        if (settled) return task;
        if (snapshot.reconciling) {
            confirmationDeadline ??= now() + confirmationMs;
            if (now() >= confirmationDeadline) {
                throw Object.assign(new Error('BUILD_TASK_TERMINAL_UNCONFIRMED'), { code: 'BUILD_TASK_TERMINAL_UNCONFIRMED' });
            }
        } else confirmationDeadline = undefined;
        await pause(1000);
    }
}

module.exports = { waitForSubmittedTask, followSubmittedTask };
