'use strict';

const { isDeepStrictEqual } = require('util');
const { createFormDriver } = require('./configuration-session');
const { gameKey } = require('./openpaas-game');

async function applyObservedCase({ testCase, identity, page, frame, template, ownsForm, api, waitFor, onRecovery }) {
    const { platform, operations } = testCase;
    const assertForm = async () => {
        if (!await ownsForm()) throw new Error('CASE_FORM_CHANGED');
    };
    const assertOwned = async () => {
        await assertForm();
        await api('guard');
    };
    if (!operations.length && !testCase.requirements.length) return { operations: [], saved: {} };
    const fields = operations.map(({ purpose, binding, before, target }) => {
        const { type, control, property } = template[purpose];
        return { key: binding.key, id: binding.controlId, type,
            ...(control === 'menu' ? { control: 'enum', enum: property.enum, enumDescriptions: property.enumDescriptions } : {}),
            ...(control === 'game' && { control }),
            before, target, steps: [] };
    });
    const changes = fields.filter(field => !isDeepStrictEqual(field.before, field.target));
    const keys = fields.map(field => field.key).concat(testCase.requirements.map(requirement => requirement.key));
    const controls = {}, fieldIssues = [];
    let saved = {};
    const snapshot = () => ({
        operations: fields.map(({ key, before, target, steps }) => ({ key, before, target, steps: [...steps] })),
        controls: { ...controls }, saved: { ...saved }, fieldIssues: [...fieldIssues],
        ...(testCase.requirements.length && { requirements: testCase.requirements }),
    });
    const markIssue = (field, stage, error, actual) => fieldIssues.push({
        field: field.key, stage, expected: field.target, reason: error.code || error.message.split('\n')[0],
        ...(actual !== undefined && { actual }),
    });
    const readSaved = async () => {
        await assertForm();
        return api('saved-fields', [platform.platformId, keys]);
    };
    const driver = createFormDriver({
        control: field => frame.locator('[id=' + JSON.stringify(field.id) + ']').filter({ visible: true }),
        frame: () => frame, metadata: field => field,
        readSavedGame: async () => (await readSaved())[gameKey],
        wait: (read, verify) => waitFor(async () => verify(await read())),
        async flush(field, target) {
            if (identity.adapter === 'creator2') {
                await page.evaluate(async () => {
                    const view = Editor.Panel.find('builder')._vm;
                    if (typeof view._sharedUi?.flush !== 'function') throw new Error('BUILDER_FORM_FLUSH_UNAVAILABLE');
                    await view._sharedUi.flush();
                });
            }
            delete saved[field.key];
            await waitFor(async () => {
                saved = await readSaved();
                return isDeepStrictEqual(saved[field.key], target);
            });
        },
    });
    const initialSaved = changes.length ? await readSaved() : undefined;
    for (const field of changes) {
        if (field.control === 'game' && field.before === '' && typeof initialSaved[field.key] === 'string') {
            field.before = initialSaved[field.key];
        }
    }
    const touched = new Set();
    const restore = async () => {
        if (!touched.size) return { status: 'not-needed' };
        try {
            const persisted = await readSaved();
            for (const field of fields) {
                const owned = field.steps.at(-1) ?? field.before;
                if (await driver.read(field) !== owned || (touched.has(field)
                    ? initialSaved[field.key] !== field.before
                        || persisted[field.key] !== owned && persisted[field.key] !== initialSaved[field.key]
                    : !isDeepStrictEqual(persisted[field.key], initialSaved[field.key]))) {
                    throw new Error('CASE_CONFIGURATION_OWNERSHIP_UNCONFIRMED: ' + field.key);
                }
            }
            for (const field of [...touched].reverse()) {
                await assertOwned();
                await driver.set(field, field.before);
            }
            for (const requirement of testCase.requirements) {
                const before = initialSaved[requirement.key];
                if ([...touched].some(field => field.key === requirement.after)
                    && requirement.controlId && typeof before === 'boolean' && before !== requirement.value
                    && (await readSaved())[requirement.key] === requirement.value) {
                    await assertOwned();
                    await driver.set({ key: requirement.key, id: requirement.controlId, type: 'boolean' }, before, requirement.value);
                }
            }
            if (!isDeepStrictEqual(await readSaved(), initialSaved)) throw new Error('CASE_RESTORATION_READBACK_MISMATCH');
            return { status: 'passed' };
        } catch (error) {
            return { status: 'failed', reason: error.message };
        }
    };
    try {
        for (const field of changes) {
            let stage = 'saved';
            try {
                saved = await readSaved();
                if (Object.hasOwn(saved, field.key) && !isDeepStrictEqual(saved[field.key], field.before))
                    throw new Error('CASE_FIELD_CHANGED: ' + field.key);
                stage = 'control';
                controls[field.key] = await driver.read(field);
                if (!isDeepStrictEqual(controls[field.key], field.before)) throw new Error('CASE_FIELD_CHANGED: ' + field.key);
                await assertOwned();
                touched.add(field);
                if (!await driver.set(field, field.target, field.before)) throw new Error('CASE_UI_CHANGE_NOT_OBSERVED: ' + field.key);
                controls[field.key] = field.target;
                field.steps.push(field.target);
            } catch (error) {
                if (error.controlActual !== undefined) controls[field.key] = error.controlActual;
                else if (error.fieldStage === 'control') delete controls[field.key];
                if (error.fieldStage === 'saved') field.steps.push(field.target);
                stage = error.fieldStage || stage;
                markIssue(field, stage, error, stage === 'saved' ? saved[field.key] : controls[field.key]);
                throw error;
            }
        }
        saved = await readSaved();
        for (const field of fields) {
            let stage = 'control';
            try {
                controls[field.key] = await driver.read(field, { rendered: true });
                if (!isDeepStrictEqual(controls[field.key], field.target)) throw new Error('CASE_UI_READBACK_MISMATCH: ' + field.key);
                stage = 'saved';
                if (!isDeepStrictEqual(saved[field.key], field.target)) throw new Error('CASE_CONFIGURATION_READBACK_MISMATCH: ' + field.key);
            } catch (error) {
                markIssue(field, stage, error, stage === 'saved' ? saved[field.key] : controls[field.key]);
                throw error;
            }
        }
        for (const requirement of testCase.requirements) {
            if (!isDeepStrictEqual(saved[requirement.key], requirement.value)) {
                const error = new Error('CASE_DERIVED_FIELD_MISMATCH: ' + requirement.key);
                markIssue({ key: requirement.key, target: requirement.value }, 'saved', error, saved[requirement.key]);
                throw error;
            }
        }
        if (onRecovery) onRecovery(restore);
        return snapshot();
    } catch (error) {
        error.configuration = snapshot();
        if (touched.size) {
            if (onRecovery && !error.stopObservation) error.configurationRestoration = await restore();
            error.stopObservation ||= error.configurationRestoration?.status !== 'passed';
        }
        throw error;
    }
}

module.exports = { applyObservedCase };
