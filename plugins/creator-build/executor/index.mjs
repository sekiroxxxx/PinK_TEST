import { randomUUID } from 'node:crypto';
import { openBuilder, readCreator3QueueWhenReady } from './adapters/creator3/session.mjs';
import { openBuilder2, readCreator2Queue } from './adapters/creator2/session.mjs';
import buildAdapter from './adapters/creator3/frozen-build.js';
import buildAdapter2 from './adapters/creator2/frozen-build.js';
import observer from './core/execution/builder-observation.js';
import automaticVersion from './core/planning/automatic-version.js';
import caseSteps from './core/planning/case-steps.js';
import agc from './core/configuration/agc-material.js';
import androidApiLevel from './core/configuration/android-api-level.js';
import history from './core/evidence/history-checks.js';
import { readAndroidToolState } from './adapters/creator3/android-tools.mjs';
import { samePath } from '../connectors/launcher/host.mjs';
export { configureAndroidTools } from './adapters/creator3/android-tools.mjs';

const { createBuildSession } = buildAdapter;
const { observeBuilder } = observer;
const { basicSteps, validateSteps } = caseSteps;
const active = new WeakSet();
const sdkObservations = new WeakMap();
const identifier = /^[a-z\d][a-z\d_.-]*$/i;

export async function assertBuilderIdle(session) {
    if (session.status().state !== 'connected') throw new Error('BUILDER_SESSION_NOT_CONNECTED');
    const queue = session.version?.startsWith('2.')
        ? await readCreator2Queue(session.browser, session.project, session.page) : await readCreator3QueueWhenReady(session.page);
    if (!history.queueIsIdle(queue)) throw history.activeQueueError();
}

async function openReadyBuilder(session, signal) {
    if (signal?.aborted) throw Object.assign(new Error('RUN_STOP_REQUESTED'), { outcome: 'stopped', stage: 'builder-startup' });
    const open = session.version?.startsWith('2.') ? openBuilder2 : openBuilder;
    try { return await open(session, { signal }); }
    catch (error) {
        // A failed panel open has not submitted a case. Confirm control and
        // queue state before allowing a different version to proceed.
        if (error.outcome === 'unknown' || session.status().state !== 'connected'
            || ['BUILDER_IDENTITY_UNVERIFIED', 'OBSERVATION_WINDOW_AMBIGUOUS'].includes(error.message)) {
            throw Object.assign(error, { outcome: 'unknown' });
        }
        try { await assertBuilderIdle(session); }
        catch (queueError) {
            throw Object.assign(new Error(error.message + ' · ' + queueError.message, { cause: error }), { outcome: 'unknown' });
        }
        throw Object.assign(error, { outcome: signal?.aborted ? 'stopped' : 'blocked', stage: 'builder-startup' });
    }
}

async function withBuilder(session, platformIds, signal, action) {
    if (active.has(session)) throw new Error('BUILDER_EXECUTOR_BUSY');
    active.add(session);
    try {
        const builder = await openReadyBuilder(session, signal);
        if (session.version?.startsWith('2.') || platformIds.length && !platformIds.some(androidApiLevel.isAndroidBuildPlatform))
            return await action(builder);
        const { sdkRevision, pending } = await readAndroidToolState(session);
        const refreshAndroidForm = sdkRevision > (sdkObservations.get(session) || 0);
        const report = await action({ ...builder, refreshAndroidForm, androidToolsPending: pending });
        if (refreshAndroidForm && (report.platforms?.some(row => row.status === 'read' && androidApiLevel.isAndroidBuildPlatform(row.id))
            || report.execution?.cases.some(row => row.task && androidApiLevel.isAndroidBuildPlatform(row.platform.platformId)))) {
            sdkObservations.set(session, sdkRevision);
        }
        return report;
    }
    finally { active.delete(session); }
}

export async function prepareCases(session, {
    platformId, platformIds = platformId === undefined ? [] : [platformId], signal, formChecks,
} = {}) {
    if (!Array.isArray(platformIds) || new Set(platformIds).size !== platformIds.length
        || platformIds.some(id => typeof id !== 'string' || !identifier.test(id))) throw new Error('BUILDER_PLATFORMS_INVALID');
    const requested = [...platformIds];
    return withBuilder(session, requested, signal, async builder => {
        const report = await observeBuilder({ ...builder, platformIds: requested, signal, formChecks });
        if (report.status === 'failed' || report.status === 'stopped') return { ...report, cases: [] };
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

export async function prepareVersionBuild(session, { targetItemId, expectedTarget, signal } = {}) {
    if (typeof targetItemId !== 'string' || !targetItemId.trim()
        || typeof expectedTarget?.version !== 'string' || typeof expectedTarget?.projectPath !== 'string') {
        throw new Error('BUILD_VERSION_TARGET_REQUIRED');
    }
    let report = { status: 'failed', buildSubmitted: false, identity: {
        creatorVersion: session.version, projectPath: session.project,
    } };
    let holdReason;
    if (session.status().state !== 'connected' || session.version !== expectedTarget.version || !samePath(session.project, expectedTarget.projectPath)) {
        holdReason = 'BUILD_CASE_TARGET_CHANGED';
    } else if (!signal?.aborted) {
        try {
            report = await prepareCases(session, { signal });
        } catch (error) {
            report.error = error?.message || String(error);
            if (error?.outcome === 'unknown' || report.error === 'BUILDER_EXECUTOR_BUSY' || session.status().state !== 'connected') {
                holdReason = report.error;
            }
        }
        if (session.status().state !== 'connected') holdReason ||= 'Builder 会话已断开';
    }
    return automaticVersion.prepareAutomaticVersion(report, {
        targetItemId, expectedTarget, makeExecution: createCaseExecution, stopped: signal?.aborted, holdReason,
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
    const materialInput = {
        projectPath: expectedTarget?.projectPath,
        supplied: expectedTarget?.agcServiceConfigPath ?? input.agcServiceConfigPath,
        replaceExisting: expectedTarget?.replaceAgcServiceConfig ?? input.replaceAgcServiceConfig,
    };
    const fallbackMaterial = agc.selectAgcMaterial(materialInput);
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
        const isAgc = platform.platformId === agc.agcPlatform;
        const legacy = isAgc && checkedSteps.find(step => step.purpose === agc.agcConfigField);
        // The optional project material is applied only if the owned form exposes its native entry.
        const agcMaterial = legacy ? agc.selectAgcMaterial({ ...materialInput, legacy }) : fallbackMaterial;
        if (!checkedSteps.length && useCurrentConfiguration !== true && !(isAgc && agcMaterial)) {
            throw new Error('BUILD_STEPS_REQUIRED: ' + platform.platformId);
        }
        return { platform: { ...platform }, steps: legacy ? checkedSteps.filter(step => step !== legacy) : checkedSteps,
            ...(agcMaterial && { agcMaterial }) };
    });

    return async (session, { signal, onProgress } = {}) => {
        if (target && (target.version !== session.version || !samePath(target.projectPath, session.project))) {
            throw new Error('BUILD_CASE_TARGET_CHANGED');
        }
        const report = await withBuilder(session, selections.map(row => row.platform.platformId), signal, async builder => observeBuilder({
            ...builder, selections, signal, run: { id: randomUUID(), signal, onProgress },
            build: (builder.host.version.startsWith('2.') ? buildAdapter2.createBuildSession : createBuildSession)(
                builder.host.projectPath, builder.builder),
        }));
        if (Object.keys(caseSource).length) report.caseSource = caseSource;
        return report;
    };
}

export async function executeCases(session, input, options) {
    return createCaseExecution(input, options)(session, options);
}
