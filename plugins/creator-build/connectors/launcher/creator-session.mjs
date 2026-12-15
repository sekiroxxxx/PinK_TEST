import { realpath } from 'node:fs/promises';
import { relative, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { LaunchError, deadline, ownWebSocket, remaining, waitFor, withDeadline } from './common.mjs';

export function pagePath(url, appPath, windows = process.platform === 'win32') {
  try {
    const paths = windows ? win32 : posix;
    const file = fileURLToPath(url, { windows });
    const entry = paths.relative(appPath, file);
    if (!entry || entry === '..' || entry.startsWith('..' + paths.sep) || paths.isAbsolute(entry)) return '';
    return file.split(paths.sep).join('/');
  } catch { return ''; }
}

function creatorPage(url, app) {
  const file = pagePath(url, app.appPath);
  return app.version.startsWith('2.')
    ? file.endsWith('/editor/index.html')
    : file.endsWith('/static/windows/main.html');
}

function creatorIdentity() {
  const E = globalThis.Editor;
  if (!E || document.readyState !== 'complete' || typeof E.Panel?.open !== 'function') return null;
  let version, project;
  for (const read of [() => E.App?.version, () => E.versions?.CocosCreator, () => E.remote?.versions?.CocosCreator]) {
    try { version = read(); if (version) break; } catch {}
  }
  for (const read of [() => E.Project?.path, () => E.projectInfo?.path]) {
    try { project = read(); if (project) break; } catch {}
  }
  return typeof version === 'string' && typeof project === 'string' ? { version, project } : null;
}

async function verifyIdentity(identity, app, project) {
  if (identity.version !== app.version || relative(project, await realpath(identity.project)) !== '')
    throw new LaunchError('creator-identity', '实际 Creator 版本或工程与所选目标不一致');
}

async function readPageIdentity(url, until) {
  // Query the existing renderer without invoking Playwright's browser-wide handshake
  // until the runtime can report its identity.
  let socket;
  try {
    return await withDeadline(() => {
      socket = new WebSocket(url);
      return new Promise((resolve, reject) => {
        socket.addEventListener('error', () => reject(new Error('页面 CDP 不可用')), { once: true });
        socket.addEventListener('close', () => reject(new Error('页面 CDP 已关闭')), { once: true });
        socket.addEventListener('message', event => {
          try {
            const data = JSON.parse(event.data);
            if (data.id === 1) resolve(data.result?.result?.value || null);
          } catch { resolve(null); }
        });
        socket.addEventListener('open', () => {
          try {
            socket.send(JSON.stringify({
              id: 1, method: 'Runtime.evaluate',
              params: { expression: '(' + creatorIdentity.toString() + ')()', returnByValue: true },
            }));
          } catch (error) { reject(error); }
        }, { once: true });
      });
    }, Math.min(until, Date.now() + 1800), 'editor-ready');
  } catch { return null; }
  finally { socket?.close(); }
}

async function waitForEditor(endpoint, app, project, until) {
  return waitFor(async () => {
    const pages = await fetch(endpoint + '/json/list', {
      redirect: 'error', signal: AbortSignal.timeout(Math.min(900, remaining(until, 'editor-ready'))),
    }).then(response => response.ok ? response.json() : []).catch(() => []);
    const targets = Array.isArray(pages) ? pages.filter(t => t.type === 'page' && creatorPage(t.url, app)) : [];
    if (targets.length > 1) throw new LaunchError('editor-ready', '编辑器页面目标不唯一');
    const url = targets[0]?.webSocketDebuggerUrl;
    if (!ownWebSocket(url, endpoint)) return false;
    const identity = await readPageIdentity(url, until);
    if (!identity) return false;
    await verifyIdentity(identity, app, project);
    return true;
  }, until, 'editor-ready');
}

export function pages(browser) {
  return browser.contexts().flatMap(context => context.pages());
}

export async function connectBrowser(endpoint, until) {
  try { return await chromium.connectOverCDP(endpoint, { noDefaults: true, timeout: remaining(until, 'playwright') }); }
  catch (error) { throw new LaunchError('playwright', error.message); }
}

async function connectCreator(host, pid, app, project, until) {
  const endpoint = await host.waitForOwnedCdp(pid, until);
  await waitForEditor(endpoint, app, project, until);
  return { endpoint, browser: await connectBrowser(endpoint, until) };
}

export function reportStatus(observer, status) {
  // An observer cannot interrupt a native operation or invalidate ownership.
  try { Promise.resolve(observer?.(Object.freeze({ ...status }))).catch(() => {}); } catch {}
}

export function creatorSession(host, owner, app, project, target, observer, template) {
  let connection;
  let detaching;
  let identity;
  let state = 'connecting';
  let processState = 'running';
  let detail = {};
  let queue = Promise.resolve();
  const snapshot = () => ({
    ...target, projectPath: project, pid: owner.pid, actualVersion: identity?.version,
    state, processState, ...detail,
  });
  const publish = (next, fields = {}) => {
    state = next;
    detail = fields;
    const status = snapshot();
    reportStatus(observer, status);
    return status;
  };
  function exclusive(action) {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  }
  async function refreshProcess(until, stage) {
    processState = 'unknown';
    processState = await withDeadline(() => host.ownedProcess(owner), until, stage) ? 'running' : 'closed';
    return processState;
  }
  function detachUntil(until) {
    if (!connection && !detaching) return;
    return withDeadline(() => {
      if (detaching) return detaching;
      const previous = connection;
      if (!previous) return;
      connection = undefined;
      // Reuse the pending disconnect after a timeout. It may still finish, but
      // it must never start a late process shutdown or QA handoff.
      detaching = Promise.resolve().then(() => previous.browser.close()).catch(error => {
        if (previous.browser.isConnected?.() !== false) connection = previous;
        throw error;
      }).finally(() => { detaching = undefined; });
      return detaching;
    }, until, 'session-detach');
  }
  function assertCanControl() {
    if (state === 'handed-off') throw new LaunchError('session', '会话已交给 QA');
  }
  function cleanupFailure(error) {
    publish('uncertain', { stage: error.stage || 'session', reason: error.message, outcome: 'unknown' });
    return Object.assign(error, { session, outcome: 'unknown' });
  }
  const session = {
    pid: owner.pid, project, template,
    get version() { return identity?.version; },
    get endpoint() { return state === 'connected' ? connection.endpoint : undefined; },
    get browser() { return state === 'connected' ? connection.browser : undefined; },
    get page() { return state === 'connected' ? connection.page : undefined; },
    status: snapshot,
    connect({ timeoutMs, until = deadline(timeoutMs) } = {}) {
      return exclusive(async () => {
        assertCanControl();
        if (state === 'closed') throw new LaunchError('session', 'Creator 已退出，请重新启动该工程');
        publish('connecting');
        try {
          if (await refreshProcess(until, 'startup') !== 'running')
            throw new LaunchError('startup', '本轮 Creator 进程已退出');
          if (!connection?.page || connection.browser.isConnected?.() === false || connection.page.isClosed?.()) {
            await detachUntil(until);
            const active = await connectCreator(host, owner.pid, app, project, until);
            connection = active;
            active.browser.on?.('disconnected', () => {
              if (connection !== active) return;
              connection = undefined;
              processState = 'unknown';
              if (state !== 'disconnected') publish('disconnected', { reason: 'Playwright 连接意外断开' });
            });
            const candidates = pages(active.browser).filter(p => creatorPage(p.url(), app));
            if (candidates.length !== 1)
              throw new LaunchError('creator-identity', 'Playwright 未找到唯一的目标编辑器页面');
            active.page = candidates[0];
            active.page.on?.('close', () => {
              if (connection !== active) return;
              processState = 'unknown';
              publish('disconnected', { reason: 'Creator 编辑器页面已关闭' });
            });
          }
          const active = connection;
          const actual = await withDeadline(() => active.page.evaluate(creatorIdentity), until, 'creator-identity');
          if (!actual) throw new LaunchError('creator-identity', '会话未读到版本与工程');
          await verifyIdentity(actual, app, project);
          if (active !== connection || active.browser.isConnected?.() === false || active.page.isClosed?.())
            throw new LaunchError('playwright', '核对期间 Creator 连接已断开');
          identity = actual;
          publish('connected');
          return session;
        } catch (error) {
          const failure = error instanceof LaunchError ? error : new LaunchError('playwright', error.message);
          try { await detachUntil(until); } catch (closeError) { throw cleanupFailure(closeError); }
          const outcome = processState === 'unknown' ? 'unknown' : 'blocked';
          if (processState === 'closed') publish('closed', { stage: failure.stage, reason: failure.message, outcome });
          else publish('blocked', { stage: failure.stage, reason: failure.message, outcome });
          throw Object.assign(failure, { session, outcome });
        }
      });
    },
    disconnect({ timeoutMs = 10000 } = {}) {
      return exclusive(async () => {
        if (state === 'closed' || state === 'handed-off') return snapshot();
        try {
          const until = deadline(timeoutMs);
          await detachUntil(until);
          await refreshProcess(until, 'session-detach');
          return publish(processState === 'closed' ? 'closed' : 'disconnected');
        } catch (error) { throw cleanupFailure(error); }
      });
    },
    close({ timeoutMs = process.platform === 'win32' ? 20000 : 10000 } = {}) {
      return exclusive(async () => {
        assertCanControl();
        if (state === 'closed') return snapshot();
        try {
          const until = deadline(timeoutMs);
          publish('closing');
          await detachUntil(until);
          processState = 'unknown';
          await host.stopOwnedProcess(owner, until);
          processState = 'closed';
          return publish('closed');
        } catch (error) { throw cleanupFailure(error); }
      });
    },
    handoff({ timeoutMs = 10000 } = {}) {
      return exclusive(async () => {
        if (state === 'handed-off') return snapshot();
        try {
          const until = deadline(timeoutMs);
          await detachUntil(until);
          if (await refreshProcess(until, 'session-handoff') === 'closed') {
            publish('closed');
            throw new LaunchError('session', 'Creator 已退出，无法交给 QA');
          }
          return publish('handed-off');
        } catch (error) {
          if (state === 'closed') throw error;
          throw cleanupFailure(error);
        }
      });
    },
  };
  return session;
}

