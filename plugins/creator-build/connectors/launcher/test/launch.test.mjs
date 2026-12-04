import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { dashboardRequest } from '../dashboard.mjs';
import { cdpArgs, deadline, ownedProcess, processes, stopOwnedProcess, waitForOwnedCdp } from '../macos.mjs';

const appPath = '/test-install/3.8.7/CocosCreator.app';
const project = '/test-project';
const editor = { file: appPath, version: '3.8.7', progress: 'finish', state: 'success' };

function withDashboard(t, { editors = [editor], registered = true, open } = {}) {
  const trace = [];
  let launchOptions = '--enable-logging';
  const profile = {
    get: () => launchOptions,
    set: (_, value) => { launchOptions = value; },
    remove: () => { launchOptions = undefined; },
  };
  const ipc = {
    send(channel, ...args) {
      trace.push([channel, ...args]);
      return { callback(fn) {
        if (channel === 'lib-editor:query') fn(null, { creator: editors });
        else if (channel === 'lib-editor:add') { editors.push({ ...editor, file: args[0] }); fn(null, undefined); }
        else if (channel === 'lib-project:queryAll')
          fn(null, registered ? [{ path: '/test-project', version: '3.8.7' }] : []);
        else if (channel === 'lib-project:add') { registered = true; fn(null, []); }
        else throw new Error('Unexpected IPC ' + channel);
      } };
    },
  };
  const previousRequire = globalThis.require;
  const previousDashboard = globalThis.Dashboard;
  globalThis.require = name => ({
    '@base/electron-base-ipc': ipc, '@base/electron-profile': { load: () => profile },
    'fs': { realpathSync: x => x }, 'path': { join: (...parts) => parts.join('/') },
  })[name];
  globalThis.Dashboard = { Project: { open: (...args) => open?.(launchOptions, ...args) } };
  t.after(() => {
    if (previousRequire === undefined) delete globalThis.require;
    else globalThis.require = previousRequire;
    if (previousDashboard === undefined) delete globalThis.Dashboard;
    else globalThis.Dashboard = previousDashboard;
  });
  return { trace, getLaunchOptions: () => launchOptions };
}

test('Dashboard selects the exact install without repeating an existing registration', async t => {
  const d = withDashboard(t);
  const selected = await dashboardRequest({ action: 'register', appPath, version: '3.8.7' });
  assert.deepEqual(selected, { appPath, version: '3.8.7', ready: true });
  assert.deepEqual(d.trace, [['lib-editor:query']]);
});

test('registers a missing install and confirms it by reading the Dashboard list again', async t => {
  const d = withDashboard(t, { editors: [] });
  assert.deepEqual(await dashboardRequest({ action: 'register', appPath, version: '3.8.7' }), {
    appPath, version: '3.8.7', ready: true,
  });
  assert.deepEqual(d.trace, [['lib-editor:query'], ['lib-editor:add', appPath, true], ['lib-editor:query']]);
});

test('Dashboard rejects registering a different install for the same version', async t => {
  const d = withDashboard(t, { editors: [{ ...editor, file: '/other/CocosCreator.app' }] });
  await assert.rejects(dashboardRequest({ action: 'register', appPath, version: '3.8.7' }), /另一份安装/);
  assert.deepEqual(d.trace, [['lib-editor:query']]);
});

test('opening a missing project registers it, scopes the flags, then restores launch options', async t => {
  const d = withDashboard(t, { registered: false, open(options, openedProject, selected) {
    assert.equal(options, ['--enable-logging', ...cdpArgs].join(' '));
    assert.equal(openedProject, project);
    assert.deepEqual(selected, editor);
    return true;
  } });
  const result = await dashboardRequest({ action: 'open', appPath, version: '3.8.7', project, portArgs: cdpArgs });
  assert.equal(result.accepted, true);
  assert.deepEqual(d.trace.filter(x => x[0] === 'lib-project:add'), [
    ['lib-project:add', project, { version: '3.8.7', slient: true }],
  ]);
  assert.equal(d.getLaunchOptions(), '--enable-logging');
});

test('Dashboard restores launch options when opening throws', async t => {
  const d = withDashboard(t, { open() { throw new Error('open failed'); } });
  await assert.rejects(dashboardRequest({ action: 'open', appPath, version: '3.8.7', project, portArgs: cdpArgs }), /open failed/);
  assert.equal(d.getLaunchOptions(), '--enable-logging');
  assert.equal(d.trace.some(x => x[0] === 'lib-project:add'), false);
});

test('finds a dynamic loopback endpoint by owner PID and protocol response', { skip: process.platform !== 'darwin' }, async t => {
  const code = [
    "const http = require('node:http');",
    "const server = http.createServer((req,res) => {",
    "  if (req.url !== '/json/version') { res.writeHead(404).end(); return; }",
    "  res.end(JSON.stringify({'Protocol-Version':'1.3',",
    "    webSocketDebuggerUrl:'ws://127.0.0.1:'+server.address().port+'/devtools/browser/test'}));",
    "});",
    "server.listen(0,'127.0.0.1',()=>console.log(server.address().port));",
  ].join('\n');
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const [data] = await once(child.stdout, 'data');
  const port = Number(data.toString().trim());
  assert.equal(await waitForOwnedCdp(child.pid, deadline(5500)), 'http://127.0.0.1:' + port);
});

test('verifies process identity before requesting exit', { skip: process.platform !== 'darwin' }, async t => {
  const child = spawn(process.execPath, ['-e', "console.log('ready'); setInterval(() => {}, 1000)"], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  await once(child.stdout, 'data');
  const owner = (await processes()).find(process => process.pid === child.pid);
  assert.ok(owner?.startedAt);
  await assert.rejects(stopOwnedProcess({ ...owner, startedAt: 'different identity' }, deadline(4000)), /身份已变化/);
  assert.ok(await ownedProcess(owner));
  await stopOwnedProcess(owner, deadline(4000));
  assert.equal(await ownedProcess(owner), null);
});

