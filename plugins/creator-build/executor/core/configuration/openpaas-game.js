'use strict';

const { UiError } = require('../execution/case-errors');
const { withChoiceMenu } = require('./choice-menu');

const gameKey = 'packages.openpaas.appid';
const gameMessages = {
    FIELD_CHOICES_CREDENTIAL_MISSING: 'Creator 当前会话缺少 SUD 登录凭据',
    FIELD_CHOICES_AUTH_FAILED: '游戏服务鉴权失败，请检查 Creator 登录状态',
    FIELD_CHOICES_FORBIDDEN: '游戏服务拒绝访问，请检查账号权限',
    FIELD_CHOICES_NETWORK_ERROR: '连接游戏服务失败或请求超时',
    FIELD_CHOICES_SERVICE_ERROR: '游戏服务返回错误',
    FIELD_CHOICES_EMPTY: '游戏服务已返回，当前没有可选游戏',
    FIELD_CHOICES_LOADING_TIMEOUT: '等待游戏列表加载超时',
    FIELD_CHOICES_UNCONFIRMED: '尚无法确认游戏列表是否加载完成',
};

function gameDiagnostic(reason) {
    const message = gameMessages[reason] || '游戏候选未就绪';
    const code = /^[A-Z][A-Z0-9_]+$/.test(reason) ? reason : 'FIELD_CHOICES_READ_FAILED';
    return 'OpenPaaS ' + message + '（' + code + '）';
}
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
        if (!choices.length) throw new UiError('FIELD_CHOICES_UNCONFIRMED', 'The Builder menu has no selectable games or confirmed list state');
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

module.exports = { gameKey, gameDiagnostic, selectedGame, readOpenPaasGames, applyOpenPaasGame };
