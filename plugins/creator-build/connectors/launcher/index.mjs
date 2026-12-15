import { dashboardDriver } from './dashboard.mjs';
import { connectBrowser, creatorSession, pagePath, pages, reportStatus } from './creator-session.mjs';
import { assertProjectCreationAllowed, creationDestination, lookupGiTemplate, readProject } from './project.mjs';
import { LaunchError, deadline, remaining, waitFor, withDeadline } from './common.mjs';
import * as host from './host.mjs';

function spawnedProcess(result) {
  return typeof result === 'object' && result !== null
    ? { pid: result.pid, parent: result.parent ?? process.pid }
    : { pid: result, parent: process.pid };
}

async function launchDirect(app, { project, projectFlag }, until) {
  if ((await host.processes()).some(p => host.isExecutable(p, app.executable) && host.hasProjectArgument(p, projectFlag, project)))
    throw new LaunchError('startup', '选定工程已有运行实例');
  remaining(until, 'startup');
  const { pid } = spawnedProcess(await host.spawnWithCdp(app.executable, [projectFlag, project], project));
  try {
    return await waitFor(async () => {
      const current = (await host.processes()).find(entry => entry.pid === pid);
      if (!current) return null;
      if (!current.startedAt || !host.isExecutable(current, app.executable) || !host.hasProjectArgument(current, projectFlag, project))
        throw new LaunchError('creator-identity', '直启进程与目标安装或工程不匹配');
      return current;
    }, until, 'startup');
  } catch (error) {
    throw Object.assign(error, { pid, outcome: 'unknown' });
  }
}

async function readCreator(creatorPath, version) {
  const app = await host.readApp(creatorPath, 'creator');
  if (version !== undefined && version !== app.version)
    throw new LaunchError('installation', 'Creator 安装版本与本轮计划不一致');
  return app;
}

async function createProject(dashboard, app, { projectPath, template, signal }, until, onCreating) {
  assertProjectCreationAllowed(signal);
  if (!dashboard || !['hello-world', 'gi'].includes(template))
    throw new LaunchError('project-template', '请选择 Dashboard 支持的 Hello World 或 GI 模板');
  const destination = await creationDestination(projectPath);
  const onlineTemplate = template === 'gi' ? await lookupGiTemplate(app.version, until) : undefined;
  onCreating?.(destination.project);
  return dashboard.create(app, destination, onlineTemplate, until, signal);
}

async function openVersion(options, dashboard, receipt) {
  const { creatorPath, projectPath, version, taskId, versionItemId, onStatus, template, timeoutMs } = options;
  if (receipt && template !== undefined) throw new LaunchError('project', '按回执打开工程时不能指定新模板');
  if (onStatus !== undefined && typeof onStatus !== 'function') throw new TypeError('onStatus 必须是函数');
  if (taskId !== undefined || versionItemId !== undefined) {
    if (typeof taskId !== 'string' || !taskId || typeof versionItemId !== 'string' || !versionItemId)
      throw new LaunchError('target', '任务 ID 和版本项 ID 必须同时提供');
  }
  const target = { taskId, versionItemId, requestedVersion: version, projectPath };
  const run = async () => {
    const until = deadline(timeoutMs);
    reportStatus(onStatus, { ...target, state: 'preparing' });
    const app = await readCreator(creatorPath, version);
    target.requestedVersion = app.version;

    const created = template !== undefined ? await createProject(dashboard, app, options, until, path => {
      target.projectPath = path;
      reportStatus(onStatus, { ...target, state: 'creating', template });
    }) : undefined;
    const justCreated = Boolean(created || receipt);
    const prepared = created?.prepared ?? await readProject(projectPath, app.version, { justCreated });
    if (receipt && (!host.samePath(receipt.projectPath, prepared.project) || !host.sameInstallation(receipt.creatorPath, app.appPath) || receipt.version !== app.version))
      throw new LaunchError('project', '工程创建回执与所选安装版本或工程路径不一致');
    target.projectPath = prepared.project;
    reportStatus(onStatus, { ...target, state: 'starting' });
    const owner = dashboard
      ? await dashboard.launch(app, prepared, { justCreated, until })
      : await launchDirect(app, prepared, until);
    const session = creatorSession(host, owner, app, prepared.project, target, onStatus, created?.template ?? receipt?.templateId);
    // Keep the owned process reachable even if editor readiness or CDP fails.
    try { return await session.connect({ until }); }
    catch (error) { throw Object.assign(error, { session }); }
  };

  try {
    return await (dashboard ? dashboard.serial(run) : run());
  } catch (error) {
    if (!error.session) {
      const outcome = error.outcome || 'blocked';
      reportStatus(onStatus, {
        ...target, state: outcome === 'unknown' ? 'uncertain' : 'blocked',
        stage: error.stage || 'preparing', reason: error.message, outcome, pid: error.pid,
      });
      error.outcome = outcome;
    }
    throw error;
  }
}

export async function startCreator(options) {
  return openVersion(options);
}

async function readDashboardOwner(pid, parent, app, until) {
  const current = (await withDeadline(host.processes, until, 'dashboard-identity')).find(entry => entry.pid === pid);
  if (!current) return null;
  if (!current.startedAt || current.parent !== parent || !host.isExecutable(current, app.executable))
    throw new LaunchError('dashboard-identity', 'Dashboard 进程归属无法确认');
  return current;
}

export async function startDashboard({ dashboardPath, timeoutMs }) {
  const app = await host.readApp(dashboardPath, 'dashboard');
  if (app.version !== '2.2.2') throw new LaunchError('dashboard', '当前自动打开接口按 Dashboard 2.2.2 验证');
  if ((await host.processes()).some(p => host.isExecutable(p, app.executable)))
    throw new LaunchError('startup', '该 Dashboard 正在运行，当前入口需要启动受控实例');
  const until = deadline(timeoutMs);
  const { pid, parent } = spawnedProcess(await host.spawnWithCdp(app.executable, []));
  let owner;
  let browser;
  try {
    owner = await readDashboardOwner(pid, parent, app, until);
    if (!owner) throw new LaunchError('startup', 'Dashboard 在接入前退出');
    const endpoint = await host.waitForOwnedCdp(pid, until);
    browser = await connectBrowser(endpoint, until);
    const page = await waitFor(async () => {
      const candidates = pages(browser).filter(p => pagePath(p.url(), app.appPath).endsWith('/dashboard-render/static/html/main.html'));
      if (candidates.length > 1) throw new LaunchError('dashboard', 'Dashboard 页面目标不唯一');
      const p = candidates[0];
      if (p && await withDeadline(() => p.evaluate(() => typeof globalThis.Dashboard?.Project?.open === 'function'), until, 'dashboard'))
        return p;
      return null;
    }, until, 'dashboard');
    const driver = dashboardDriver(host, page, app, pid);
    const identity = await driver.request({ action: 'inspect' }, until);
    if (identity.version !== app.version || !identity.canOpen)
      throw new LaunchError('dashboard', '实际 Dashboard 版本或打开工程入口不匹配');

    let released = false;
    let detaching;
    const detach = until => withDeadline(() => {
      if (released) return;
      detaching ??= Promise.resolve().then(() => browser.close())
        .then(() => { released = true; })
        .finally(() => { detaching = undefined; });
      return detaching;
    }, until, 'dashboard-detach');
    return {
      pid, endpoint, version: identity.version,
      listCreators: () => driver.request({ action: 'list' }, deadline(timeoutMs)),
      addCreator(creatorPath) {
        return driver.serial(async () => {
          const selected = await host.readApp(creatorPath, 'creator');
          return driver.request({
            action: 'register', appPath: selected.appPath, executable: selected.executable,
            version: selected.version,
          }, deadline(timeoutMs));
        });
      },
      openCreator(options) {
        return openVersion({ ...options, timeoutMs: options.timeoutMs ?? timeoutMs }, driver);
      },
      async listProjectTemplates({ creatorPath, version, timeoutMs: requestTimeout }) {
        const selected = await readCreator(creatorPath, version);
        const until = deadline(requestTimeout ?? timeoutMs);
        const [local, gi] = await Promise.allSettled([
          driver.request({
            action: 'hello-world-template', appPath: selected.appPath, executable: selected.executable,
            resourcesPath: selected.resourcesPath, version: selected.version,
          }, until, 'project-template'),
          lookupGiTemplate(selected.version, until),
        ]);
        function unavailable(template, reason) { return { template, status: 'unavailable', reason }; }
        function unknown(template, failure) { return { template, status: 'unknown', reason: failure.message }; }
        return [
          local.status === 'rejected' ? unknown('hello-world', local.reason)
            : local.value.available ? { template: 'hello-world', status: 'available' }
              : unavailable('hello-world', '所选 Creator 安装缺少可用的本地 Hello World 模板'),
          gi.status === 'fulfilled' ? { template: 'gi', status: 'available' }
            : gi.reason.reasonCode === 'template_unavailable' ? unavailable('gi', gi.reason.message)
              : unknown('gi', gi.reason),
        ];
      },
      createProjectFromTemplate(options) {
        return driver.serial(async () => {
          const selected = await readCreator(options.creatorPath, options.version);
          const created = await createProject(driver, selected, options, deadline(options.timeoutMs ?? timeoutMs));
          return {
            dashboardPath: app.appPath, creatorPath: selected.appPath, version: selected.version,
            projectPath: created.prepared.project, template: options.template, templateId: created.template,
          };
        });
      },
      async openCreatedProject(options, receipt) {
        if (!receipt || !host.sameInstallation(receipt.dashboardPath, app.appPath))
          throw new LaunchError('project', '工程创建回执与所选 Dashboard 不一致');
        return openVersion({ ...options, timeoutMs: options.timeoutMs ?? timeoutMs }, driver, receipt);
      },
      openCreatorFromTemplate(options) {
        return openVersion({
          ...options, timeoutMs: options.timeoutMs ?? timeoutMs, template: options.template ?? 'hello-world',
        }, driver);
      },
      disconnect: () => driver.serial(() => detach(deadline(10000)), { closing: true }),
      close({ timeoutMs = process.platform === 'win32' ? 20000 : 10000 } = {}) {
        // The caller must settle Creator first. Keep the driver's admission
        // check so an uncertain project launch cannot be cleared by closing.
        return driver.serial(async () => {
          const until = deadline(timeoutMs);
          await detach(until);
          await host.stopOwnedProcess(owner, until, 'dashboard-close');
          return { pid: owner.pid, state: 'closed' };
        });
      },
    };
  } catch (error) {
    // Startup may already have used its entire budget. Give cleanup a separate
    // bounded window, and never signal a Dashboard whose owner cannot be proved.
    const cleanupUntil = deadline(5000);
    let processState = 'unknown';
    let cleanupError;
    try {
      if (owner === undefined) owner = await readDashboardOwner(pid, parent, app, cleanupUntil);
      if (owner) await host.stopOwnedProcess(owner, cleanupUntil, 'dashboard-cleanup');
      processState = 'closed';
    } catch (failure) { cleanupError = failure.message; }
    if (browser) {
      try { await withDeadline(() => browser.close(), cleanupUntil, 'dashboard-cleanup'); }
      catch (failure) { cleanupError ??= failure.message; }
    }
    throw Object.assign(error, {
      pid, processState, cleanupError, outcome: cleanupError ? 'unknown' : 'blocked',
    });
  }
}
