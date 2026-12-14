'use strict';

const path = require('path');
const { isDeepStrictEqual } = require('util');
const { outputDirectory, persistedTasks, readPackageSnapshot, failureMessage } = require('./task-evidence');
const { readFieldValue } = require('../../core/configuration/case-fields');
const { readLegacyOpenPaasTimeout } = require('../../core/configuration/openpaas-form');
const { isTerminalState } = require('../../core/evidence/history-checks');
const { assertProjectOutput, assertTaskOutput } = require('../../core/evidence/build-output-path');
const { runtimePlatformId, matchesBuildPlatform, taskProgress, taskFailureDetail } = require('../../core/execution/build-receipts');

const agcEntry = { file: 'proj/settings.gradle', title: 'AGC Gradle 工程配置' };

function actualParameter(options, key) {
    const value = readFieldValue(options, key);
    return key === 'sourceMaps' && typeof value === 'boolean' ? String(value) : value;
}

const buildTerminal = state => state !== 'generated' && isTerminalState(state);
const batchTime = native => native.options?.__builderUiBuildAllBatchTime;
const isLinkedCandidate = native => native.options?.__builderUiAutoLinkedBuild === true
    && matchesBuildPlatform({ platformId: 'openpaas' }, native.options.platform, native.options.builderPlatform);

function createBuildSession(projectPath, builder) {
    return {
        isPrimary(native, prepared) {
            return matchesBuildPlatform(prepared, native.options?.platform, native.options?.builderPlatform);
        },
        isLinkedCandidate,
        isLinked(primary, linked) {
            const stamp = batchTime(primary);
            return isLinkedCandidate(linked) && Number.isSafeInteger(stamp) && stamp > 0 && batchTime(linked) === stamp;
        },
        expectsLinked(primary) {
            return Number.isSafeInteger(batchTime(primary)) && batchTime(primary) > 0;
        },
        preflight({ platform }, registered) {
            return this.prepare({ platform, operations: [] }, registered);
        },
        async prepare(testCase, registered) {
            const platformId = testCase.platform.platformId;
            if (!registered.includes(platformId)) throw new Error('BUILD_PLATFORM_NOT_REGISTERED');
            const settings = await builder.preferences.get(platformId);
            const expected = Object.fromEntries(testCase.operations.map(({ binding, target }) => [binding.key, target]));
            const changed = Object.entries(expected).find(([key, value]) => !isDeepStrictEqual(actualParameter(settings, key), value));
            if (changed) {
                const [field, value] = changed;
                throw Object.assign(new Error('BUILD_CONFIGURATION_CHANGED: ' + field), { fieldIssue: {
                    field, stage: 'before-submit', expected: value, actual: actualParameter(settings, field),
                    reason: '提交前读到的 Builder 保存值与本轮目标不一致',
                } });
            }
            if (typeof settings.buildMode !== 'string' || !settings.buildMode) throw new Error('BUILD_MODE_UNCONFIRMED');
            if (settings.buildMode !== 'normal') throw new Error('BUILD_MODE_UNSUPPORTED: ' + settings.buildMode);
            const outputPath = outputDirectory(projectPath, settings);
            assertProjectOutput(projectPath, outputPath);
            return { outputPath, platformId, runtimePlatformId: await runtimePlatformId(builder, platformId), expected };
        },
        receipt(native, apiTask, prepared, linked = false) {
            if (linked) prepared = { platformId: 'openpaas', expected: {} };
            const options = native.options;
            if (native.type !== 'build' || native.stage !== 'build'
                || !linked && isLinkedCandidate(native)
                || !matchesBuildPlatform(prepared, options?.platform, options?.builderPlatform ?? apiTask?.builderPlatform)) {
                throw new Error('BUILD_TASK_SCOPE_MISMATCH');
            }
            const outputPath = !linked || options.outputName && options.buildPath ? outputDirectory(projectPath, options) : undefined;
            if (!linked) assertTaskOutput(projectPath, outputPath, prepared.outputPath);
            const terminal = buildTerminal(native.state) && !!apiTask && buildTerminal(apiTask.state);
            if (terminal && (native.state === 'success') !== (apiTask.state === 'success')) {
                throw new Error('BUILD_TASK_TERMINAL_MISMATCH');
            }
            const packages = new Map();
            let pending = false, mismatch = false;
            const parameters = Object.fromEntries(Object.entries(prepared.expected).map(([key, expected]) => {
                let value = actualParameter(options, key);
                if (key.startsWith('packages.')) {
                    const [, plugin, ...fields] = key.split('.');
                    if (!packages.has(plugin)) packages.set(plugin, readPackageSnapshot(projectPath, native.id, plugin)?.value);
                    const snapshot = packages.get(plugin);
                    if (snapshot !== undefined) {
                        const field = fields.join('.');
                        value = readFieldValue(snapshot, field);
                        if (value === undefined && plugin === 'openpaas') value = readLegacyOpenPaasTimeout(snapshot, field);
                    }
                    if (!terminal && value === undefined) { pending = true; return [key, value]; }
                }
                if (!isDeepStrictEqual(value, expected)) mismatch = true;
                return [key, value];
            }));
            const state = terminal ? native.state === 'success' ? 'success' : 'failed' : 'running';
            const failure = state === 'failed' ? taskFailureDetail(projectPath, {
                message: failureMessage(native, apiTask),
                log: options.logDest || apiTask?.options?.logDest,
                options,
            }) : {};
            return { id: native.id, builderPlatform: prepared.platformId,
                nativePlatform: options.platform, nativeState: native.state, apiState: apiTask?.state,
                state, stage: native.stage, progress: taskProgress(apiTask?.progress ?? native.progress), parameters, ...failure,
                parametersMatch: linked ? undefined : mismatch ? false : pending ? undefined : true, outputPath,
                ...(state === 'success' && prepared.platformId === 'huawei-agc' && { artifactEntry: { ...agcEntry } }),
                reference: 'creator3.persisted-task.options' };
        },
    };
}

module.exports = { createBuildSession };
