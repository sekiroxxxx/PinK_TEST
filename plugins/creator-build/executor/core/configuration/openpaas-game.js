'use strict';

const { UiError } = require('../execution/case-errors');

const gameKey = 'packages.openpaas.appid';
// The built-in form renders existing games as "ID (name)" and actions as text.
const gameId = label => /^(\d+)\s+[(（](.+)[)）]$/u.exec(label)?.[1];

async function withGameMenu(control, frame, visit) {
    if (await control.getAttribute('aria-expanded') === 'true') {
        throw new UiError('UI_CHOICE_MENU_ALREADY_OPEN', 'OpenPaaS game menu is already open');
    }
    let list, picked = false;
    await control.click();
    try {
        const listId = await control.getAttribute('aria-controls');
        list = frame.locator('[role="listbox"][id=' + JSON.stringify(listId || '') + ']');
        await list.waitFor({ state: 'visible' });
        const choices = (await list.getByRole('option').evaluateAll(options => options.map(option => ({
            label: (option.innerText || '').trim(),
            enabled: option.getAttribute('aria-disabled') !== 'true' && !option.matches(':disabled'),
        })))).flatMap(option => {
            const value = option.enabled && gameId(option.label);
            return value ? [{ ...option, value }] : [];
        });
        if (new Set(choices.map(choice => choice.value)).size !== choices.length) {
            throw new UiError('OPENPAAS_GAME_AMBIGUOUS', 'OpenPaaS game IDs are ambiguous in this menu');
        }
        return await visit(choices, async (choice, onClick) => {
            const option = list.getByRole('option', { name: choice.label, exact: true });
            if (await option.count() !== 1) throw new UiError('OPENPAAS_GAME_AMBIGUOUS', 'OpenPaaS game has no unique menu item');
            onClick();
            picked = true;
            await option.click();
        });
    } finally {
        if (!picked) {
            try {
                if (list && await list.isVisible()) await control.click();
                else await control.press('Escape');
                if (list) await list.waitFor({ state: 'hidden' });
                if (await control.getAttribute('aria-expanded') === 'true') throw new Error('OpenPaaS game menu remains open');
            } catch (error) {
                throw Object.assign(new UiError('OPENPAAS_GAME_MENU_RESTORE_FAILED', error.message), { stopObservation: true });
            }
        }
    }
}

async function selectedGame(control) {
    return gameId((await control.innerText()).trim()) || '';
}

async function readOpenPaasGames(control, frame) {
    const selected = await selectedGame(control);
    const choices = await withGameMenu(control, frame, options => options);
    if (await selectedGame(control) !== selected) {
        throw Object.assign(new UiError('OPENPAAS_GAME_CHANGED', 'Opening the game menu changed its selection'), { stopObservation: true });
    }
    if (!choices.length) throw new UiError('OPENPAAS_GAMES_UNAVAILABLE', 'The Builder menu has no selectable existing game');
    return { selected, choices };
}

async function applyOpenPaasGame({ control, frame, value, wait, flush }) {
    const page = frame.page();
    let accepted = false, inputPerformed = false;
    let stage = 'control';
    const onMessage = message => {
        if (inputPerformed && message.text().startsWith('[builder-ui][portal][env][service-apply]')) accepted = true;
    };
    page.on('console', onMessage);
    try {
        await withGameMenu(control, frame, async (choices, pick) => {
            const choice = choices.find(item => item.value === value);
            if (!choice) throw new UiError('OPENPAAS_GAME_UNAVAILABLE', 'The selected game is unavailable in the current Builder menu');
            await pick(choice, () => { inputPerformed = true; });
        });
        await wait(async () => accepted && await selectedGame(control) === value
            && await control.getAttribute('aria-invalid') !== 'true', trueValue => trueValue === true);
        stage = 'saved';
        await flush();
        return true;
    } catch (error) {
        if (inputPerformed) error.stopObservation = true;
        throw Object.assign(error, { inputPerformed, fieldStage: stage });
    } finally {
        page.off('console', onMessage);
    }
}

module.exports = { gameKey, selectedGame, readOpenPaasGames, applyOpenPaasGame };
