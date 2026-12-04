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

module.exports = { isTerminalState };
