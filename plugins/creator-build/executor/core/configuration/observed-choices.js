'use strict';

const { isDeepStrictEqual } = require('util');

// This function consumes the current host's choice identities. It does not
// infer compatibility from labels or select a substitute for an explicit target.
function validateObservedChoices(choices) {
    const invalid = () => { throw Object.assign(new Error('OBSERVED_CHOICES_INVALID'), { code: 'OBSERVED_CHOICES_INVALID' }); };
    if (!Array.isArray(choices)) invalid();
    for (let i = 0; i < choices.length; i++) {
        const choice = choices[i];
        if (!choice || !Object.hasOwn(choice, 'value') || choice.value === undefined
            || choice.enabled !== undefined && typeof choice.enabled !== 'boolean'
            || choice.disabled !== undefined && typeof choice.disabled !== 'boolean'
            || choice.enabled === true && choice.disabled === true
            || choices.slice(0, i).some(previous => isDeepStrictEqual(previous.value, choice.value))) invalid();
    }
    return choices;
}

const isAvailable = choice => choice.enabled !== false && choice.disabled !== true;

function availableObservedChoices(choices) {
    return validateObservedChoices(choices).filter(isAvailable);
}

function assessObservedChoice({ choices, target, current }) {
    const match = validateObservedChoices(choices).find(choice => isDeepStrictEqual(choice.value, target));
    if (!match || !isAvailable(match)) return { status: 'unavailable', reason: match ? 'TARGET_DISABLED' : 'TARGET_NOT_OFFERED' };
    return { status: 'available', alreadySelected: isDeepStrictEqual(current, target) };
}

module.exports = { assessObservedChoice, availableObservedChoices };
