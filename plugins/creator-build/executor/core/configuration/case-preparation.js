'use strict';

const { fieldConstraints } = require('./case-credibility');
const { defaultTarget } = require('../planning/case-generation');
const { lockedRemoteValue, supportsBundleLink } = require('./main-bundle-configuration');
const { choiceReasons } = require('./runtime-choices');

const modelKinds = { text: 'text', number: 'number', toggle: 'boolean', menu: 'select' };

function modelFields(template, identity, platform, { runtimeChoices = {}, selectedCompression, modelOnly } = {}) {
    const results = new Map();
    for (const [purpose, definition] of Object.entries(template)) {
        const { key, binding, property, control, type, androidApiLevel } = definition;
        let choices;
        const source = Object.hasOwn(runtimeChoices, key) ? runtimeChoices[key] : undefined;
        if (source) {
            if (source.state === 'unconfirmed' && !modelOnly) continue;
            if (source.state !== 'ready') {
                const cause = source.state === 'failed' ? source.failure : source.state;
                results.set(purpose, { reason: choiceReasons[cause] || choiceReasons[source.state] });
                continue;
            }
            if (!Array.isArray(source.choices) || !source.choices.every(choice => typeof choice?.value === type
                && typeof choice.label === 'string' && choice.label.trim())
                || new Set(source.choices.map(choice => choice.value)).size !== source.choices.length) {
                results.set(purpose, { reason: 'OBSERVED_CHOICES_INVALID' });
                continue;
            }
            choices = source.choices.filter(choice => !choice.disabled && !choice.missing).map(({ value, label }) => ({ value, label }));
        } else {
            if (purpose === 'startScene' || androidApiLevel || !property.builderControlId
                || property.builderFieldKind !== modelKinds[control]) continue;
            if (property.builderReadonly) {
                results.set(purpose, { reason: 'FIELD_NOT_EDITABLE' });
                continue;
            }
            if (control === 'menu') {
                choices = property.enum.map((value, index) => ({ value, label: property.enumDescriptions[index] }))
                    .filter(choice => !property.builderUnavailableChoices.includes(choice.value));
            }
        }
        if (purpose === 'compression') choices = choices?.filter(choice => lockedRemoteValue(choice.value) === undefined
            || supportsBundleLink(identity, template));
        if (choices?.length === 0) {
            results.set(purpose, { reason: 'FIELD_CHOICES_UNAVAILABLE' });
            continue;
        }
        const constraints = fieldConstraints(property, purpose, control);
        if (constraints?.pattern !== undefined) {
            try { new RegExp(constraints.pattern, 'u'); }
            catch {
                results.set(purpose, { reason: 'FIELD_CONSTRAINT_INVALID' });
                continue;
            }
        }
        const suggestedValue = purpose === 'compression' && choices?.some(choice => choice.value === selectedCompression)
            ? defaultTarget({ purpose, before: selectedCompression, allowedValues: choices.map(choice => choice.value) }, platform).target
            : undefined;
        results.set(purpose, { field: { id: purpose, key, scope: binding.schemaOwner, label: property.title || key,
            control, constraints, choices, ...(suggestedValue !== undefined && { suggestedValue }) } });
    }
    return results;
}

module.exports = { modelFields };
