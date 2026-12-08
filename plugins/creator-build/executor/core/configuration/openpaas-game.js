'use strict';

const { UiError } = require('../execution/case-errors');
const { withChoiceMenu } = require('./choice-menu');

const gameKey = 'packages.openpaas.appid';
// The built-in form renders existing games as "ID (name)" and actions as text.
const gameId = label => /^(\d+)\s+[(（](.+)[)）]$/u.exec(label)?.[1];

function gameChoices(options) {
    const choices = options.flatMap(option => {
        const value = option.enabled && gameId(option.label);
        return value ? [{ ...option, value }] : [];
    });
    if (new Set(choices.map(choice => choice.value)).size !== choices.length) {
        throw new UiError('OPENPAAS_GAME_AMBIGUOUS', 'OpenPaaS game IDs are ambiguous in this menu');
    }
    return choices;
}

async function selectedGame(control) {
    return gameId((await control.innerText()).trim()) || '';
}

async function readOpenPaasGames(control, frame) {
    return withChoiceMenu(control, frame, gameKey, ({ selected: label, options }) => {
        const selected = gameId(label) || '';
        const choices = gameChoices(options);
        if (!choices.length) throw new UiError('OPENPAAS_GAMES_UNAVAILABLE', 'The Builder menu has no selectable existing game');
        const current = choices.find(choice => choice.value === selected);
        return { selected, choices: current ? [current, ...choices.filter(choice => choice !== current)] : choices };
    });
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
        await withChoiceMenu(control, frame, gameKey, async ({ options, pick }) => {
            const choice = gameChoices(options).find(item => item.value === value);
            if (!choice) throw new UiError('OPENPAAS_GAME_UNAVAILABLE', 'The selected game is unavailable in the current Builder menu');
            await pick(choice.label, () => { inputPerformed = true; });
        });
        await wait(async () => accepted && await selectedGame(control) === value
            && await control.getAttribute('aria-invalid') !== 'true', trueValue => trueValue === true);
        stage = 'saved';
        await flush();
        return true;
    } catch (error) {
        if (inputPerformed || error.choiceCleanupError || error.code === 'UI_CHOICE_MENU_ALREADY_OPEN') error.stopObservation = true;
        throw Object.assign(error, { inputPerformed, fieldStage: stage });
    } finally {
        page.off('console', onMessage);
    }
}

module.exports = { gameKey, selectedGame, readOpenPaasGames, applyOpenPaasGame };
