'use strict';

const { validFieldKey } = require('../configuration/case-fields');
const { validText } = require('../configuration/case-credibility');

const rules = { name: 'generated-name', compression: 'different-compression' };
const compressionTargets = ['merge_all_json', 'none'];

function generatedName({ platformId, categoryId }) {
    const prefix = categoryId + '-';
    return 'selftest_' + (platformId.startsWith(prefix) ? platformId.slice(prefix.length) : platformId).replace(/[^a-z\d_]/gi, '_');
}

function basicSteps(fields, platform) {
    return Object.entries(rules).filter(([purpose]) => fields === undefined || fields.some(field => field.id === purpose
        && !field.restriction && (field.status === 'verified' || field.status === 'declared' || field.reason === 'FIELD_EVIDENCE_REQUIRED')))
        .map(([purpose, rule]) => {
            const field = fields?.find(row => row.id === purpose);
            const name = purpose === 'name' && platform && field?.status === 'verified' && generatedName(platform);
            return name && validText(name, field.constraints || {}) ? { purpose, target: name } : { purpose, rule };
        });
}

function orderedSteps(steps) {
    const compression = steps.findIndex(step => step.purpose === 'compression');
    const remote = steps.findIndex(step => step.purpose === 'remote');
    if (remote < 0 || compression <= remote) return steps;
    return steps.filter(step => step.purpose !== 'remote').flatMap(step =>
        step.purpose === 'compression' ? [step, steps[remote]] : [step]);
}

function mergeSteps(base, ...changes) {
    const steps = new Map(base.map(step => [step.purpose, step]));
    for (const draft of changes) {
        for (const [purpose, change] of draft || []) {
            if (change === null) steps.delete(purpose);
            else steps.set(purpose, { purpose, target: change.target });
        }
    }
    return orderedSteps([...steps.values()]);
}

function validateSteps(steps) {
    const own = (row, key) => Object.prototype.hasOwnProperty.call(row, key);
    const valid = Array.isArray(steps) && steps.every(row => row && own(row, 'purpose') && validFieldKey(row.purpose)
        && Object.keys(row).length === 2
        && (own(row, 'target')
            && (typeof row.target === 'string' || typeof row.target === 'boolean' || Number.isFinite(row.target))
            || own(row, 'rule') && own(rules, row.purpose) && rules[row.purpose] === row.rule))
        && new Set(steps.map(row => row.purpose)).size === steps.length;
    if (!valid) throw new Error('BUILD_STEPS_INVALID');
    return orderedSteps(steps);
}

module.exports = { basicSteps, mergeSteps, validateSteps, generatedName, compressionTargets };
