#!/usr/bin/env node
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { CreatorSessions } from '../executor/session.mjs';
import dispatch from '../executor/core/execution/dispatch-order.js';
import { createCaseExecution, prepareCases } from '../executor/index.mjs';

const usage = [
    'creator-build run --creator <安装路径> --project <工程> --version <版本> [--platform <平台>] --cases <新用例文件> [--dashboard <Dashboard 路径>]',
    'creator-build prepare --creator <安装路径> --project <工程> --version <版本> [--platform <平台>] [--dashboard <Dashboard 路径>]',
    'creator-build execute --creator <安装路径> --project <工程> --version <版本> --cases <用例 JSON> [--dashboard <Dashboard 路径>]',
    'run 和 prepare 可重复指定 --platform，省略时读取当前 Builder 的全部平台。run 保存后等待 execute、execute close 或 quit。',
].join('\n');

async function waitForExecution(file, signal, preparedCases, expectedTarget) {
    if (signal.aborted) return;
    console.error('用例已生成到 ' + file + '。编辑保存后输入 execute 开始，输入 execute close 在结束后关闭，或输入 quit 退出。');
    const input = createInterface({ input: process.stdin, crlfDelay: Infinity, signal });
    try {
        for await (const line of input) {
            if (signal.aborted) return;
            const answer = line.trim();
            if (answer === 'quit') return;
            if (answer === 'execute' || answer === 'execute close') {
                try {
                    const edited = await readCases(file);
                    const execute = createCaseExecution(edited, { preparedCases, expectedTarget });
                    return { execute, edited, cleanup: answer === 'execute close' ? 'close' : 'handoff' };
                } catch (error) {
                    console.error('请修正用例后重新输入 execute。' + error.message);
                    continue;
                }
            }
            console.error('请输入 execute、execute close 或 quit。');
        }
    } finally {
        input.close();
    }
}

const safePreparation = report => !report.preserveWindow && !dispatch.preparationHold(report) && report.status !== 'failed'
    && report.tasks?.idle === true && report.tasks.unchanged
    && ['passed', 'not-needed'].includes(report.restoration?.status);
const safeExecution = report => report.tasks?.idle === true && !!report.execution && !dispatch.executionHold(report)
    && !report.execution.cases.some(row => row.preserveWindow);
const readCases = async file => JSON.parse(await readFile(file, 'utf8'));

async function assertNewCaseFile(file) {
    try { await lstat(file); }
    catch (error) {
        if (error.code === 'ENOENT') return;
        throw error;
    }
    throw new Error('CASE_FILE_EXISTS: ' + file);
}

async function main() {
    const [command, ...args] = process.argv.slice(2);
    if (!command || command === '--help') {
        console.log(usage);
        return;
    }
    const { values } = parseArgs({ args, options: {
        creator: { type: 'string' }, project: { type: 'string' }, version: { type: 'string' },
        platform: { type: 'string', multiple: true }, cases: { type: 'string' }, dashboard: { type: 'string' },
    } });
    if (!['run', 'prepare', 'execute'].includes(command) || !values.creator || !values.project || !values.version?.startsWith('3.')
        || (command === 'execute' && (values.platform || !values.cases))
        || (command === 'run' && !values.cases) || (command === 'prepare' && values.cases)) throw new Error(usage);

    if (command === 'run') await assertNewCaseFile(values.cases);
    const target = {
        creatorPath: resolve(values.creator), projectPath: await realpath(resolve(values.project)),
        version: values.version, launchMode: values.dashboard ? 'dashboard' : 'direct',
        ...(values.dashboard && { dashboardPath: resolve(values.dashboard) }),
    };
    const standalone = command === 'execute' && createCaseExecution(await readCases(values.cases), { expectedTarget: target });
    const abort = new AbortController();
    const stop = () => abort.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    const sessions = new CreatorSessions();
    let session, report, preparation;
    let cleanup = 'disconnect';
    const runOptions = {
        signal: abort.signal,
        onProgress: status => console.error(JSON.stringify(status)),
    };
    try {
        session = await sessions.acquire(target, randomUUID());
        if (abort.signal.aborted) throw new Error('RUN_STOP_REQUESTED');
        if (command === 'execute') {
            report = await standalone(session, runOptions);
            if (safeExecution(report)) cleanup = 'handoff';
        } else {
            report = await prepareCases(session, { platformIds: values.platform, signal: abort.signal });
            if (safePreparation(report)) cleanup = 'close';
            if (command === 'run' && cleanup === 'close' && report.cases.length) {
                const preparedCases = report.cases;
                preparation = {
                    status: report.status, identity: report.identity, tasks: report.tasks, session: session.status(),
                    platforms: report.platforms.map(({ id, status, reason }) => ({ id, status, reason })),
                };
                await writeFile(values.cases, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
                cleanup = 'disconnect';
                const decision = await waitForExecution(values.cases, abort.signal, preparedCases, target);
                if (!decision || abort.signal.aborted) report = { ...report, status: 'stopped' };
                else {
                    await session.connect();
                    report = await decision.execute(session, runOptions);
                    const selected = new Set(decision.edited.cases.map(row => row.platform.platformId));
                    for (const platform of preparation.platforms) platform.selected = selected.has(platform.id);
                    if (preparation.status === 'partial' && report.status === 'passed') report.status = 'partial';
                    if (safeExecution(report)) cleanup = decision.cleanup;
                }
            }
        }
    } catch (error) {
        session ||= error.session;
        if (command === 'prepare' && error.stage === 'builder-startup' && error.outcome === 'blocked') cleanup = 'close';
        report = { status: error.outcome === 'stopped' ? 'stopped' : 'failed',
            error: error.message, stage: error.stage, outcome: error.outcome };
    }
    if (preparation) report.preparation = preparation;
    if (session) {
        try {
            if (cleanup === 'close') report.session = await sessions.closeCurrent();
            else if (cleanup === 'handoff') report.session = await sessions.handoff() ?? session.status();
            else report.session = await sessions.release();
        } catch (error) {
            report.session = session.status();
            report.sessionError = error.message;
            report.status = 'failed';
        }
    }
    if (sessions.dashboard) {
        try {
            const close = report.session?.state === 'closed' || (!session && report.outcome === 'blocked');
            const dashboard = await sessions.finishDashboard(!close);
            if (close) report.dashboard = dashboard;
        }
        catch (error) {
            report.dashboardError = error.message;
            report.status = 'failed';
        }
    }
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.status === 'passed' ? 0 : ['partial', 'stopped'].includes(report.status) ? 2 : 1;
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
