import { randomUUID } from 'node:crypto';
import { openBuilder } from './adapters/creator3/session.mjs';
import buildAdapter from './adapters/creator3/frozen-build.js';
import observer from './core/execution/builder-observation.js';
import caseSteps from './core/planning/case-steps.js';

const { createBuildSession } = buildAdapter;
const { observeBuilder } = observer;
const { basicSteps, validateSteps } = caseSteps;
const active = new WeakSet();
const identifier = /^[a-z\d][a-z\d_.-]*$/i;

async function withBuilder(session, action) {
    if (active.has(session)) throw new Error('BUILDER_EXECUTOR_BUSY');
    active.add(session);
    try { return await action(await openBuilder(session)); }
    finally { active.delete(session); }
}

export async function prepareCases(session, { platformId, platformIds = platformId === undefined ? [] : [platformId] } = {}) {
    if (!Array.isArray(platformIds) || new Set(platformIds).size !== platformIds.length
        || platformIds.some(id => typeof id !== 'string' || !identifier.test(id))) throw new Error('BUILDER_PLATFORMS_INVALID');
    const requested = [...platformIds];
    return withBuilder(session, async builder => {
        const report = await observeBuilder({ ...builder, platformIds: requested });
        if (report.status === 'failed') return { ...report, cases: [] };
        if (!report.tasks.unchanged || !['passed', 'not-needed'].includes(report.restoration.status))
            return { ...report, status: 'failed', error: 'BUILD_PREPARATION_AUDIT_FAILED', cases: [] };
        const cases = report.platforms.filter(row => row.status === 'read').map(row => {
            const platform = { categoryId: row.categoryId, platformId: row.id };
            const fields = row.editableFields.map(field => ({ ...field, status: 'verified' }));
            return {
                platform, title: row.cardLabel, editableFields: row.editableFields,
                steps: basicSteps(fields, platform),
            };
        });
        return { ...report, cases };
    });
}

export function createCaseExecution(input, { preparedCases, expectedTarget } = {}) {
    if (!Array.isArray(input?.cases) || !input.cases.length) throw new Error('BUILD_CASES_REQUIRED');
    const target = expectedTarget && { version: expectedTarget.version, projectPath: expectedTarget.projectPath };
    const caseSource = Object.fromEntries(['creatorVersion', 'builderUiVersion', 'builderWebVersion', 'projectPath']
        .flatMap(key => typeof input.identity?.[key] === 'string' ? [[key, input.identity[key]]] : []));
    const selected = new Set();
    const platformKey = platform => platform.categoryId + ':' + platform.platformId;
    const available = preparedCases && new Set(preparedCases.map(row => platformKey(row.platform)));
    const selections = input.cases.map(row => {
        const { platform, steps, useCurrentConfiguration } = row || {};
        if (typeof platform?.categoryId !== 'string' || !identifier.test(platform.categoryId)
            || typeof platform?.platformId !== 'string' || !identifier.test(platform.platformId)) {
            throw new Error('BUILD_CASE_INVALID');
        }
        const id = platformKey(platform);
        if (available && !available.has(id)) throw new Error('BUILD_PLATFORM_OUTSIDE_PREPARATION: ' + platform.platformId);
        if (selected.has(id)) throw new Error('BUILD_PLATFORM_DUPLICATE: ' + platform.platformId);
        selected.add(id);
        const checkedSteps = validateSteps(structuredClone(steps));
        if (!checkedSteps.length && useCurrentConfiguration !== true) {
            throw new Error('BUILD_STEPS_REQUIRED: ' + platform.platformId);
        }
        return { platform: { ...platform }, steps: checkedSteps };
    });

    return async (session, { signal, onProgress } = {}) => {
        if (target && (target.version !== session.version || target.projectPath !== session.project)) {
            throw new Error('BUILD_CASE_TARGET_CHANGED');
        }
        const report = await withBuilder(session, async builder => observeBuilder({
            ...builder, selections, run: { id: randomUUID(), signal, onProgress },
            build: createBuildSession(builder.host.projectPath, builder.builder),
        }));
        if (Object.keys(caseSource).length) report.caseSource = caseSource;
        return report;
    };
}

export async function executeCases(session, input, options) {
    return createCaseExecution(input, options)(session, options);
}
