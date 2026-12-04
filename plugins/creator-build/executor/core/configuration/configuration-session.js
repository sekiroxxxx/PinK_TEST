'use strict';

const { UiError } = require('../execution/case-errors');
const { choiceValue, choiceLabel } = require('./choice-binding');
const { selectedGame, applyOpenPaasGame } = require('./openpaas-game');

// Metadata supplies value identities; the opened control supplies availability.
// The caller limits observation to supported fields.
async function readRenderedChoices(control, frame, metadata, key) {
    if (await control.count() !== 1 || !await control.isVisible()) {
        throw new UiError('UI_CHOICES_UNAVAILABLE', 'Missing unique visible choice control: ' + key);
    }
    // A popup can repeat the trigger's accessible label. Bind the trigger before opening it.
    const id = await control.getAttribute('id');
    control = id ? frame.locator('[id=' + JSON.stringify(id) + ']')
        : control.and(frame.locator('button,[role="combobox"]'));
    if (await control.count() !== 1 || await control.getAttribute('role') === 'listbox') {
        throw new UiError('UI_CHOICE_CONTROL_UNBOUND', 'Choice trigger has no unique identity: ' + key);
    }
    if (!await control.isEnabled()) throw new UiError('UI_CONTROL_NOT_EDITABLE', 'Choice control is not editable: ' + key);
    const declaredActions = metadata.actions === undefined ? [] : metadata.actions;
    if (!Array.isArray(declaredActions) || declaredActions.some(action => !action || typeof action.id !== 'string' || !action.id
        || typeof action.label !== 'string' || !action.label || action.enabled !== undefined && typeof action.enabled !== 'boolean')
        || new Set(declaredActions.map(action => action.id)).size !== declaredActions.length) {
        throw new UiError('UI_CHOICE_ACTIONS_INVALID', 'Choice action metadata is invalid: ' + key);
    }
    const selectedText = (await control.innerText()).trim();
    const selectedValue = choiceValue(metadata, selectedText, key);
    if (declaredActions.some(action => action.label === selectedText)) throw new UiError('UI_CHOICE_AMBIGUOUS', 'Selected value conflicts with a declared action: ' + key);
    let opened = false, listbox, failure, observation;
    try {
        if (await control.getAttribute('aria-expanded') === 'true') {
            throw new UiError('UI_CHOICE_MENU_ALREADY_OPEN', 'Choice menu was already open: ' + key);
        }
        await control.click(); opened = true;
        const ids = (await control.getAttribute('aria-controls') || '').trim().split(/\s+/).filter(Boolean);
        if (ids.length !== 1) throw new UiError('UI_CHOICE_MENU_UNBOUND', 'Choice menu has no unique control association: ' + key);
        listbox = frame.locator('[id=' + JSON.stringify(ids[0]) + ']');
        if (await listbox.count() !== 1 || await listbox.getAttribute('role') !== 'listbox') {
            throw new UiError('UI_CHOICE_MENU_UNBOUND', 'Associated choice list is unavailable: ' + key);
        }
        await listbox.waitFor({ state: 'visible' });
        const visible = await listbox.getByRole('option', { includeHidden: true }).evaluateAll(nodes => nodes.filter(node => {
            const style = getComputedStyle(node);
            return node.getClientRects().length && style.display !== 'none' && style.visibility !== 'hidden'
                && !node.closest('[hidden],[aria-hidden="true"]');
        }).map(node => ({ label: (node.innerText || '').trim(), enabled: !node.matches(':disabled')
            && node.getAttribute('aria-disabled') !== 'true' && !node.hasAttribute('data-disabled') })));
        const options = [], actions = [];
        for (const option of visible) {
            const matches = declaredActions.filter(action => action.label === option.label);
            if (matches.length) {
                if (matches.length !== 1 || metadata.enumDescriptions.includes(option.label)) {
                    throw new UiError('UI_CHOICE_AMBIGUOUS', 'Rendered item has conflicting value or action identities: ' + key);
                }
                const action = matches[0];
                if (typeof action.enabled === 'boolean' && action.enabled !== option.enabled) {
                    throw new UiError('UI_CHOICE_ACTION_STATE_MISMATCH', 'Rendered action state differs from its declaration: ' + key);
                }
                actions.push({ id: action.id, enabled: option.enabled });
            } else options.push({ ...option, value: choiceValue(metadata, option.label, key) });
        }
        if (!options.length || new Set(options.map(option => option.value)).size !== options.length) {
            throw new UiError('UI_CHOICES_AMBIGUOUS', 'Rendered choices are empty or duplicate: ' + key);
        }
        if (new Set(actions.map(action => action.id)).size !== actions.length) throw new UiError('UI_CHOICES_AMBIGUOUS', 'Rendered actions are duplicate: ' + key);
        observation = { source: 'rendered-options', selectedValue, options, actions };
        return observation;
    } catch (error) {
        failure = error instanceof UiError ? error
            : new UiError('UI_CHOICE_OBSERVATION_FAILED', 'Could not inspect the rendered choices: ' + key);
        throw failure;
    } finally {
        if (opened) {
            try {
                if (listbox) {
                    // A tooltip may consume Escape before the menu receives it.
                    if (await listbox.isVisible()) await control.click();
                    await listbox.waitFor({ state: 'hidden' });
                } else await control.press('Escape');
                if (await control.getAttribute('aria-expanded') === 'true') throw new Error('Choice menu remains open');
                if (choiceValue(metadata, (await control.innerText()).trim(), key) !== selectedValue) {
                    throw new UiError('UI_CHOICE_INSPECTION_CHANGED_VALUE', 'Reading choices changed the selection: ' + key);
                }
                if (observation) observation.inspection = { source: 'current-menu', controlBound: true,
                    menuBound: true, closed: true, selectionUnchanged: true };
            } catch (error) {
                const cleanup = error instanceof UiError ? error
                    : new UiError('UI_CHOICE_MENU_RESTORE_FAILED', 'Choice inspection did not restore the menu state: ' + key);
                if (cleanup !== error) cleanup.cause = error;
                if (failure) failure.choiceCleanupError = { code: cleanup.code, message: cleanup.message };
                else {
                    cleanup.choiceCleanupError = { code: cleanup.code, message: cleanup.message };
                    throw cleanup;
                }
            }
        }
    }
}

function createFormDriver({ control, frame, metadata, wait, flush, readSavedGame }) {
    async function read(field, { rendered = false } = {}) {
        const locator = control(field);
        if (await locator.count() !== 1 || !await locator.isVisible()) throw new Error('Missing unique visible control: ' + field.key);
        if (field.control === 'game') {
            const current = await selectedGame(locator);
            return current || (!rendered && await readSavedGame()) || '';
        }
        if (field.type === 'boolean') return locator.isChecked();
        if (field.control === 'enum') return choiceValue(metadata(field), (await locator.innerText()).trim(), field.key);
        const value = await locator.inputValue();
        return field.type === 'number' ? Number(value) : value;
    }
    async function set(field, value, expectedBefore) {
        const current = await read(field);
        if (expectedBefore !== undefined && current !== expectedBefore) throw new Error('CASE_FIELD_CHANGED: ' + field.key);
        if (current === value) return false;
        const locator = control(field);
        if (!await locator.isEnabled()) throw Object.assign(new UiError('UI_CONTROL_NOT_EDITABLE', 'Control is not editable: ' + field.key), { inputPerformed: false });
        if (field.control === 'game') {
            return applyOpenPaasGame({ control: locator, frame: frame(), value, wait, flush: () => flush(field, value) });
        }
        let inputPerformed = false;
        let actual, stage = 'control';
        try {
            if (field.type === 'boolean') await locator.setChecked(value);
            else if (field.control === 'enum') {
                const label = choiceLabel(metadata(field), value, field.key);
                await locator.click();
                await frame().getByRole('option', { name: label, exact: true }).click();
            } else { await locator.fill(String(value)); inputPerformed = true; await locator.press('Tab'); }
            inputPerformed = true;
            await wait(async () => (actual = await read(field)), current => current === value, 'UI target did not settle: ' + field.key);
            stage = 'saved';
            await flush(field, value);
            return true;
        } catch (error) {
            Object.assign(error, { inputPerformed, fieldStage: stage, controlActual: actual });
            throw error;
        }
    }
    return { read, set };
}

module.exports = { readRenderedChoices, createFormDriver };
