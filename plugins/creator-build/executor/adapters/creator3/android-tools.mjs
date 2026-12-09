import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { deadline, waitFor, withDeadline } from '../../../connectors/launcher/common.mjs';

const tools = [
    { field: 'sdkPath', preference: 'androidSDK', title: 'Android SDK' },
    { field: 'ndkPath', preference: 'androidNDK', title: 'Android NDK' },
];
const pending = new Map();
let sdkRevision = 0;

function toolResult(tool, status, path = '', error) {
    return { title: tool.title + ' · ' + (error || path),
        values: { field: tool.field, status, path, ...(error && { error }) } };
}

export function androidToolsResult(items) {
    const confirmed = items.filter(item => item.values.status === 'saved').length;
    const unknown = items.some(item => ['unknown', 'skipped'].includes(item.values.status));
    const message = unknown ? 'Android 工具路径写入待确认'
        : confirmed === items.length ? 'Creator 已回读 Android 工具路径'
            : confirmed ? '部分 Android 工具路径未能确认' : 'Creator 未能确认 Android 工具路径';
    return { message, items };
}

export async function inspectAndroidToolPaths(input) {
    const fields = tools.flatMap(tool => {
        const path = input?.[tool.field];
        return path === undefined || path === '' ? [] : [{ ...tool, path }];
    });
    if (!fields.length) throw new Error('请至少提供一个 Android SDK 或 NDK 目录');
    const requested = [], rejected = [];
    for (const field of fields) {
        if (typeof field.path !== 'string' || !isAbsolute(field.path)) {
            rejected.push(toolResult(field, 'failed', '', '需要完整目录路径'));
            continue;
        }
        const path = await realpath(field.path).catch(() => undefined);
        const info = path && await stat(path).catch(() => undefined);
        if (!info?.isDirectory()) rejected.push(toolResult(field, 'failed', '', '目录不存在或无法读取'));
        else requested.push({ ...field, path });
    }
    return { requested, rejected };
}

function readConfig(session, key) {
    return withDeadline(() => session.page.evaluate(async preference => ({
        config: await Editor.Profile.getConfig('program', preference, 'global') ?? null,
    }), key), deadline(5000), 'android-tools-readback');
}

function settle(tool, operation, readback) {
    if (!readback || (!operation.acknowledged && readback.config?.path !== operation.expected)) return false;
    if (pending.get(tool.field) === operation) {
        pending.delete(tool.field);
        if (tool.field === 'sdkPath' && readback.config?.path !== operation.previous) sdkRevision++;
    }
    return true;
}

export async function readAndroidToolState(session) {
    await Promise.all(tools.map(async tool => {
        const operation = pending.get(tool.field);
        if (!operation) return;
        const readback = await readConfig(session, tool.preference).catch(() => undefined);
        settle(tool, operation, readback);
    }));
    return { sdkRevision, pending: [...pending.keys()] };
}

async function writeToolPath(session, tool) {
    const waiting = () => toolResult(tool, pending.has(tool.field) ? 'unknown' : 'skipped', '',
        'Creator 的上一项工具路径写入待确认');
    if (pending.size) return waiting();
    const before = await readConfig(session, tool.preference).catch(() => undefined);
    if (!before) return toolResult(tool, 'failed', '', '无法读取 Creator 当前设置');
    const current = before.config;
    if (current != null && (typeof current !== 'object' || Array.isArray(current))) {
        return toolResult(tool, 'failed', '', 'Creator 的工具路径配置格式不受支持');
    }
    if (current?.path === tool.path) return toolResult(tool, 'saved', current.path);
    if (pending.size) return waiting();

    const operation = { expected: tool.path, previous: current?.path, acknowledged: false };
    pending.set(tool.field, operation);
    const writing = Promise.resolve().then(() => session.page.evaluate(async ({ key, value }) => {
        try { await Editor.Profile.setConfig('program', key, value, 'global'); return {}; }
        catch (error) { return { error: error.message }; }
    }, { key: tool.preference, value: { ...current, path: tool.path } }))
        .then(result => {
            operation.acknowledged = true;
            operation.error = result.error;
        }, () => {});
    await withDeadline(() => writing, deadline(15000), 'android-tools-configuration').catch(() => {});
    const saved = await readConfig(session, tool.preference).catch(() => undefined);
    if (!settle(tool, operation, saved)) return toolResult(tool, 'unknown', '', '写入已发起，尚无法确认 Creator 保存的路径');
    if (saved.config?.path !== tool.path) {
        return toolResult(tool, 'failed', saved.config?.path || '', operation.error || 'Creator 未保存所选路径');
    }
    return toolResult(tool, 'saved', saved.config.path);
}

export async function configureAndroidTools(session, input, inspected) {
    const { requested, rejected } = inspected || await inspectAndroidToolPaths(input);
    if (!requested.length) return androidToolsResult(rejected);
    const version = /^3\.(\d+)\./.exec(session.version || '');
    if (session.status().state !== 'connected' || !session.page || !version || Number(version[1]) < 7) {
        throw new Error('当前 Creator 会话无法使用此 Android 工具设置入口');
    }
    const until = deadline(45000);
    await waitFor(async () => {
        try {
            await withDeadline(() => session.page.evaluate(key =>
                Editor.Message.request('program', 'query-program-info', key), requested[0].preference), until, 'android-tools-ready');
            return true;
        } catch (error) {
            if (!error.message.includes('Message does not exist: program - query-program-info')) throw error;
            return false;
        }
    }, until, 'android-tools-ready');
    await readAndroidToolState(session);
    const items = [...rejected];
    for (const field of requested) items.push(await writeToolPath(session, field));
    return androidToolsResult(tools.flatMap(tool => items.filter(item => item.values.field === tool.field)));
}
