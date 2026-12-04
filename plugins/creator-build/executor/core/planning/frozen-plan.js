'use strict';

const path = require('path');
const { contentDigest } = require('../content-digest');

const formatVersion = 1;
const id = value => typeof value === 'string' && /^[a-z\d][a-z\d_.-]*$/i.test(value);
const digest = value => typeof value === 'string' && /^[a-f\d]{64}$/.test(value);
const platformKey = ({ categoryId, platformId }) => JSON.stringify([categoryId, platformId]);
const selectionKeys = ['identity', 'mode', 'scope', 'cases', 'diagnostics'];

function requirePlan(condition, code, details) {
    if (!condition) throw Object.assign(new Error(code), { code, details });
}

function freeze(value) {
    if (value && typeof value === 'object') {
        Object.values(value).forEach(freeze);
        Object.freeze(value);
    }
    return value;
}

function checkCases(cases, platforms, hostDigest) {
    const ids = new Set();
    for (const testCase of cases) {
        requirePlan(id(testCase?.id) && testCase.intent && Array.isArray(testCase.operations)
            && Array.isArray(testCase.retained) && Array.isArray(testCase.requirements)
            && testCase.requirements.every(requirement => requirement?.kind === 'derived-field')
            && Object.keys(testCase).every(key => ['id', 'platform', 'intent', 'operations', 'retained', 'requirements', 'source'].includes(key)),
        'PLAN_CASE_INVALID', { caseId: testCase?.id });
        const { id: caseId, platform, source } = testCase;
        requirePlan(platform && platforms.has(platformKey(platform)), 'PLAN_CASE_OUTSIDE_SCOPE', { caseId, platform });
        requirePlan(!ids.has(caseId), 'PLAN_CASE_DUPLICATE', { caseId });
        requirePlan(source?.hostDigest === hostDigest, 'PLAN_CASE_HOST_MISMATCH', { caseId });
        ids.add(caseId);
    }
}

function freezePlan(selection) {
    requirePlan(selection && Object.keys(selection).every(key => selectionKeys.includes(key)), 'PLAN_INPUT_INVALID');
    const { identity, mode, scope, cases, diagnostics = [] } = selection;
    const flavor = identity?.os === 'win32' ? path.win32 : path.posix;
    const major = typeof identity?.creatorVersion === 'string' && /^(2|3)\./.exec(identity.creatorVersion);
    requirePlan(major && identity.adapter === 'creator' + major[1] && typeof identity.projectPath === 'string'
        && flavor.isAbsolute(identity.projectPath) && ['os', 'builderUiVersion', 'builderWebVersion']
            .every(key => typeof identity[key] === 'string' && identity[key]), 'PLAN_IDENTITY_INVALID');
    requirePlan(['configuration-only', 'build'].includes(mode), 'PLAN_MODE_INVALID');
    requirePlan(Array.isArray(scope) && scope.length && scope.every(platform => id(platform?.categoryId) && id(platform?.platformId)),
        'PLAN_SCOPE_INVALID');
    const platforms = new Set(scope.map(platformKey));
    requirePlan(platforms.size === scope.length, 'PLAN_SCOPE_DUPLICATE');
    requirePlan([cases, diagnostics].every(Array.isArray), 'PLAN_INPUT_INVALID');
    requirePlan(diagnostics.every(record => record?.platform && platforms.has(platformKey(record.platform))), 'PLAN_DIAGNOSTIC_OUTSIDE_SCOPE');
    checkCases(cases, platforms, contentDigest(identity));
    const content = JSON.parse(JSON.stringify({ formatVersion, identity, mode, scope, cases, diagnostics }));
    return freeze({ ...content, digest: contentDigest(content) });
}

function verifyFrozenPlan(plan, { digest: approvedDigest, identity } = {}) {
    requirePlan(plan?.formatVersion === formatVersion && digest(approvedDigest), 'PLAN_APPROVAL_INVALID');
    const { digest: planDigest, formatVersion: version, ...selection } = plan;
    requirePlan(planDigest === approvedDigest && contentDigest({ formatVersion: version, ...selection }) === approvedDigest, 'PLAN_DIGEST_CHANGED');
    requirePlan(identity && contentDigest(selection.identity) === contentDigest(identity), 'PLAN_IDENTITY_CHANGED');
    return freezePlan(selection);
}

module.exports = { freezePlan, verifyFrozenPlan };
