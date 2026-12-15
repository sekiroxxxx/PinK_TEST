import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { writeJson } from './results.mjs';
import { assertProjectCreationAllowed } from '../connectors/launcher/project.mjs';
import { sameInstallation, samePath } from '../connectors/launcher/host.mjs';

const templateTitles = { 'hello-world': 'Hello World', gi: 'GI' };
const validId = value => typeof value === 'string' && /^[a-z\d][\w.-]{0,199}$/i.test(value);
const absolute = value => typeof value === 'string' && isAbsolute(value);

function installation(input) {
    const { dashboardPath, creatorPath, version } = input || {};
    if (!absolute(dashboardPath) || !absolute(creatorPath) || typeof version !== 'string' ||
        !/^[23]\.\d+\.\d+(?:[-+].*)?$/.test(version))
        throw new Error('请选择 Dashboard 和具体的 Creator 安装版本');
    return { dashboardPath, creatorPath, version };
}

function result(record) {
    const { request, expectedProjectPath, status, reason, reasonCode, receipt } = record;
    const message = reason || { creating: '正在创建工程', created: '工程已创建并核对版本登记' }[status];
    return { message, items: [{ title: request.projectName || '创建工程', values: {
        requestId: request.requestId, ...(request.targetItemId && { targetItemId: request.targetItemId }),
        status, ...(expectedProjectPath && { expectedProjectPath }),
        ...(receipt && { creationReceiptId: request.requestId, projectPath: receipt.projectPath, version: receipt.version }),
        ...(reason && { reason }), ...(reasonCode && { reasonCode }),
    } }] };
}

export function projectCreationActions({ dataDirectory, sessions, exclusive }) {
    const active = new Set();
    const directory = () => join(dataDirectory, 'project-creations');
    const filename = id => id + '.json';
    async function read(requestId) {
        if (!validId(requestId)) throw new Error('建项请求号无效');
        const record = await readFile(join(directory(), filename(requestId)), 'utf8').then(JSON.parse, error => {
            if (error.code !== 'ENOENT') throw error;
            return null;
        });
        if (record && record.request?.requestId !== requestId) throw new Error('建项记录与请求号不一致');
        return record;
    }
    function observed(record) {
        if (record.status === 'creating' && !active.has(record.request.requestId))
            return result({ ...record, status: 'unknown', reason: '建项未收到确认，请核对原目标路径和 Dashboard 登记' });
        return result(record);
    }
    function replay(record, request) {
        if (isDeepStrictEqual(record.request, request)) return observed(record);
        return result({ request: record.request, expectedProjectPath: record.expectedProjectPath,
            status: 'blocked', reasonCode: 'request_conflict', reason: '同一建项请求号的参数已变更，原记录保留' });
    }
    return {
        async listTemplates(input) {
            const target = installation(input);
            return exclusive(async () => {
                const dashboard = await sessions.dashboardFor(await realpath(target.dashboardPath));
                const choices = await dashboard.listProjectTemplates(target);
                return { message: '已查询所选版本的工程模板', items: choices.map(choice => ({
                    title: templateTitles[choice.template],
                    values: { ...choice, creatorPath: target.creatorPath, version: target.version },
                })) };
            });
        },
        async create(input, { alreadyExclusive = false, signal } = {}) {
            const { requestId, targetItemId, dashboardPath, creatorPath, version, template, parentDirectory, projectName } = input || {};
            if (!validId(requestId) || targetItemId !== undefined && !validId(targetItemId))
                throw new Error('建项请求号或版本项编号无效');
            const request = { requestId, ...(targetItemId && { targetItemId }),
                dashboardPath, creatorPath, version, template, parentDirectory, projectName };
            const prior = await read(requestId);
            if (prior) return replay(prior, request);
            let target;
            try { target = installation(input); }
            catch (error) {
                return result({ request: { requestId, targetItemId }, status: 'blocked',
                    reasonCode: 'invalid_installation', reason: error.message });
            }
            if (typeof template !== 'string' || !Object.hasOwn(templateTitles, template) || !absolute(parentDirectory) ||
                typeof projectName !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(projectName))
                return result({ request: { requestId, targetItemId }, status: 'blocked',
                    reasonCode: 'invalid_destination', reason: '请选择模板和父目录，工程名仅支持字母、数字、下划线和连字符' });
            const run = async () => {
                const existing = await read(requestId);
                if (existing) return replay(existing, request);
                assertProjectCreationAllowed(signal);
                const expectedProjectPath = join(parentDirectory, projectName);
                let record = { request, expectedProjectPath, status: 'creating' };
                active.add(requestId);
                try {
                    // Persist the intent before the native call. A caller that loses
                    // its reply can query this request without replaying creation.
                    await writeJson(directory(), filename(requestId), record);
                    try {
                        assertProjectCreationAllowed(signal);
                        const dashboard = await sessions.dashboardFor(await realpath(target.dashboardPath));
                        assertProjectCreationAllowed(signal);
                        const receipt = await dashboard.createProjectFromTemplate({
                            ...target, projectPath: expectedProjectPath, template, ...(signal && { signal }),
                        });
                        record = { ...record, status: 'created', receipt };
                    } catch (error) {
                        record = { ...record, status: ['unknown', 'stopped'].includes(error.outcome) ? error.outcome : 'blocked',
                            reason: error.message, reasonCode: error.reasonCode };
                    }
                    if (record.status === 'unknown') sessions.uncertain = record.reason;
                    try {
                        await writeJson(directory(), filename(requestId), record);
                    } catch (error) {
                        const reason = '建项结果未能保存，请核对原目标：' + error.message;
                        sessions.uncertain = reason;
                        return result({ request, expectedProjectPath, status: 'unknown', reason });
                    }
                    return result(record);
                } finally { active.delete(requestId); }
            };
            return alreadyExclusive ? run() : exclusive(run);
        },
        async status({ requestId } = {}) {
            const record = await read(requestId);
            return record ? observed(record)
                : result({ request: { requestId }, status: 'unknown', reason: '未找到可核验的建项记录' });
        },
        async receipt(id, target) {
            const record = await read(id);
            const receipt = record?.status === 'created' && record.receipt;
            if (!receipt || !samePath(receipt.projectPath, target.projectPath) || !sameInstallation(receipt.creatorPath, target.creatorPath) ||
                !sameInstallation(receipt.dashboardPath, target.dashboardPath) || receipt.version !== target.version)
                throw new Error('建项回执与本轮 Dashboard、Creator 安装、版本或工程路径不一致');
            return receipt;
        },
    };
}
