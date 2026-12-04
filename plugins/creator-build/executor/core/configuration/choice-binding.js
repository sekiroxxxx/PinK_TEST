'use strict';

const { UiError } = require('../execution/case-errors');

function choices(data, key) {
    if (!Array.isArray(data.enum) || !Array.isArray(data.enumDescriptions)
        || !data.enum.length || data.enum.length !== data.enumDescriptions.length) {
        throw new UiError('UI_CHOICES_UNAVAILABLE', 'Choice metadata is incomplete: ' + key);
    }
    return data.enumDescriptions;
}
function choiceValue(data, text, key) {
    const labels = choices(data, key), matches = labels.flatMap((label, index) => label === text ? [index] : []);
    if (matches.length !== 1) throw new UiError('UI_CHOICE_AMBIGUOUS', 'Displayed choice has no unique declared identity: ' + key);
    return data.enum[matches[0]];
}
function choiceLabel(data, value, key) {
    const labels = choices(data, key), matches = data.enum.flatMap((entry, index) => entry === value ? [index] : []);
    if (matches.length !== 1) throw new UiError('UI_CHOICE_UNAVAILABLE', 'Target is not a unique available choice: ' + key);
    const label = labels[matches[0]];
    if (!label || labels.filter(entry => entry === label).length !== 1) {
        throw new UiError('UI_CHOICE_AMBIGUOUS', 'Target choice label is not unique: ' + key);
    }
    return label;
}

module.exports = { choiceValue, choiceLabel };
