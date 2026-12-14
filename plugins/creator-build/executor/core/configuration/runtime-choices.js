'use strict';

const { setTimeout: delay } = require('node:timers/promises');

const choiceReasons = {
    empty: 'FIELD_CHOICES_EMPTY',
    failed: 'FIELD_CHOICES_READ_FAILED',
    missingCredential: 'FIELD_CHOICES_CREDENTIAL_MISSING',
    auth: 'FIELD_CHOICES_AUTH_FAILED',
    forbidden: 'FIELD_CHOICES_FORBIDDEN',
    network: 'FIELD_CHOICES_NETWORK_ERROR',
    service: 'FIELD_CHOICES_SERVICE_ERROR',
    unconfirmed: 'FIELD_CHOICES_UNCONFIRMED',
    timeout: 'FIELD_CHOICES_LOADING_TIMEOUT',
};

async function waitForRuntimeChoices(read, state, { signal, timeoutMs = 8000, intervalMs = 150 } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (state.state === 'loading') {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return { state: 'timeout' };
        try { await delay(Math.min(remaining, intervalMs), undefined, { signal }); }
        catch (error) {
            if (!signal?.aborted) throw error;
            throw Object.assign(new Error('RUN_STOP_REQUESTED'), { stopObservation: true });
        }
        state = await read();
        if (signal?.aborted) throw Object.assign(new Error('RUN_STOP_REQUESTED'), { stopObservation: true });
    }
    return state;
}

module.exports = { choiceReasons, waitForRuntimeChoices };
