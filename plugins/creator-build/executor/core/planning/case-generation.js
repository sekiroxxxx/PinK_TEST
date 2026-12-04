'use strict';

const { contentDigest } = require('../content-digest');
const { validText, fieldResult, verifyCaseInputs } = require('../configuration/case-credibility');
const { lockedRemoteValue } = require('../configuration/main-bundle-configuration');
const { generatedName, compressionTargets } = require('./case-steps');

const goal = 'basic-name-compression';

function defaultTarget(field, platform) {
    if (field.purpose === 'compression') {
        if (lockedRemoteValue(field.before) !== undefined) return { reason: 'protected-compression' };
        const target = compressionTargets.find(value => value !== field.before && field.allowedValues.includes(value));
        return target === undefined ? { reason: 'no-safe-alternative' } : { target };
    }
    const name = generatedName(platform);
    const target = [name, name + '_2'].find(value => value !== field.before && validText(value, field.constraints));
    return target === undefined ? { reason: 'no-safe-alternative' } : { target };
}

function caseId(identity, platform, targets) {
    const type = targets === undefined ? 'basic' : 'custom-' + contentDigest(targets).slice(0, 12);
    return [identity.adapter, platform.platformId, type].join('.');
}

function generateCase(credibility) {
    if (credibility.status !== 'verified') return { diagnostics: credibility.diagnostics };
    const { identity, platform, explicit, fields, derived, targets } = credibility;
    const operations = [], retained = [];
    const diagnostics = [...credibility.diagnostics];
    for (const field of fields) {
        const { purpose } = field;
        if (field.status === 'retain') {
            retained.push({ purpose, key: field.key, reason: field.reason });
            continue;
        }
        const { target, reason } = explicit ? field : defaultTarget(field, platform);
        if (reason) {
            retained.push({ purpose, key: field.key, reason });
        } else {
            operations.push({ purpose, binding: field.binding, before: field.before, target });
        }
    }
    return {
        caseDefinition: {
            id: caseId(identity, platform, targets),
            platform,
            intent: { goal: explicit ? 'custom-fields' : goal, source: explicit ? 'explicit' : 'default' },
            operations,
            retained,
            requirements: derived ? [derived] : [],
            source: {
                references: credibility.source,
                hostDigest: contentDigest(identity),
            },
        },
        diagnostics,
    };
}

function bindCaseSteps(testCase, observed) {
    const { identity, platform, template } = observed;
    const retained = [], targets = [];
    const steps = testCase.intent.steps;
    for (const step of steps) {
        const { purpose } = step;
        if (!step.rule) { targets.push([purpose, step.target]); continue; }
        const field = template[purpose] && fieldResult(observed, template[purpose], purpose, { explicit: false, requiredChoices: [] });
        const choice = field?.status === 'verified' ? defaultTarget(field, platform)
            : { reason: field?.reason || 'FIELD_SCHEMA_UNAVAILABLE' };
        if (choice.reason) retained.push({ purpose, key: field?.key, reason: choice.reason });
        else targets.push([purpose, choice.target]);
    }
    if (!targets.length) {
        if (steps.length) {
            return { diagnostics: retained.map(({ purpose, key, reason }) => ({
                platform, stage: 'binding', status: 'blocked', purpose, key, reason,
            })) };
        }
        return { caseDefinition: { ...testCase, retained }, diagnostics: [] };
    }
    const resolvedTargets = Object.fromEntries(targets);
    const verified = verifyCaseInputs(observed, { identity, platform, targets: resolvedTargets }, { template });
    const generated = generateCase(verified);
    if (!generated.caseDefinition) return generated;
    const { operations, requirements } = generated.caseDefinition;
    return { caseDefinition: { ...testCase, operations: steps.flatMap(step => operations.filter(op => op.purpose === step.purpose)),
        requirements, retained }, diagnostics: generated.diagnostics };
}

module.exports = { generateCase, caseId, bindCaseSteps, defaultTarget };
