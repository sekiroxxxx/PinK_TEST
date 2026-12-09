'use strict';

function displayState(status) {
    if (['queued', 'waiting'].includes(status)) return 'waiting';
    if (['building', 'processing', 'normal', 'compiling'].includes(status)) return 'building';
    if (['failure', 'failed'].includes(status)) return 'failure';
    if (['cancel', 'cancelled', 'canceled'].includes(status)) return 'cancelled';
    return ['success', 'generated'].includes(status) ? status : undefined;
}

function isTerminalState(status) {
    return ['success', 'failure', 'cancelled', 'generated'].includes(displayState(status));
}

const activeQueueCode = 'OBSERVATION_TASK_STATE_UNSAFE';

function queueIsIdle({ free, tasks }) {
    if (typeof free !== 'boolean' || !Array.isArray(tasks) || tasks.some(task => typeof task?.state !== 'string')) {
        throw new Error('BUILDER_QUEUE_INVALID');
    }
    return free && tasks.every(task => isTerminalState(task.state));
}

function activeQueueError() {
    return Object.assign(new Error(activeQueueCode), { code: activeQueueCode });
}

module.exports = { isTerminalState, queueIsIdle, activeQueueCode, activeQueueError };
