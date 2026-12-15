import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LaunchError, cdpArgs, remaining, waitFor, withDeadline } from './common.mjs';
import { assertProjectCreationAllowed } from './project.mjs';
import { readProject } from './project.mjs';

// Executed in the verified Dashboard renderer. Keep all arguments explicit.
export async function dashboardRequest({
  action, appPath, executable, resourcesPath, version, project, portArgs, directory, name, dashboardRender, onlineTemplate, requireRegistered,
}) {
  const req = globalThis.require;
  const ipc = req('@base/electron-base-ipc');
  const fs = req('fs'), path = req('path');
  const real = value => { try { return fs.realpathSync(value); } catch { return null; } };
  const isWin = process.platform === 'win32';
  const norm = value => {
    const resolved = real(value);
    if (!resolved) return '';
    const cleaned = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
    return isWin ? cleaned.toLowerCase() : cleaned;
  };
  const same = (left, right) => {
    const a = norm(left), b = norm(right);
    return Boolean(a && b && a === b);
  };
  const editorAppPath = entry => {
    const file = real(entry?.file);
    if (!file) return null;
    return path.basename(file).toLowerCase() === 'cocoscreator.exe' ? path.dirname(file) : file;
  };
  const selectedEditor = entry => entry.version === version &&
    (same(editorAppPath(entry), appPath) || (Boolean(executable) && same(entry.file, executable)));
  const invoke = (channel, args, timeout) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(channel + ' 超时')), timeout);
    ipc.send(channel, ...args).callback((err, result) => {
      clearTimeout(timer);
      if (err) reject(new Error(channel + ' 返回错误'));
      else resolve(result);
    });
  });
  const send = (channel, ...args) => invoke(channel, args, 6500);
  const editors = async () => {
    const data = await send('lib-editor:query');
    return Array.isArray(data) ? data : Object.values(data || {}).flatMap(value => Array.isArray(value) ? value : []);
  };
  const matchEditor = records => {
    const matches = records.filter(selectedEditor);
    if (matches.length > 1) throw new Error('匹配该版本和路径的安装记录不唯一');
    return matches[0];
  };
  if (action === 'inspect') {
    return { version: ipc.sendSync('lib-config:getAppVersion'), canOpen: typeof globalThis.Dashboard?.Project?.open === 'function' };
  }
  if (action === 'list') {
    return (await editors()).flatMap(e => {
      const install = editorAppPath(e);
      if (!install || !/^([23])\.\d/.test(e.version)) return [];
      return [{ appPath: install, version: e.version, ready: e.state === 'success' && e.progress === 'finish' && !e.upgrading }];
    });
  }

  if (action === 'register') {
    let records = await editors();
    let editor = matchEditor(records);
    if (!editor) {
      if (records.some(e => e.version === version && !selectedEditor(e)))
        throw new Error('Dashboard 已登记该版本的另一份安装');
      await send('lib-editor:add', isWin && executable ? executable : appPath, true);
      records = await editors();
      editor = matchEditor(records);
      if (!editor) throw new Error('Dashboard 登记后未读回指定安装');
    }
    return { appPath, version, ready: editor.state === 'success' && editor.progress === 'finish' && !editor.upgrading };
  }
  const requireReadyEditor = async () => {
    const editor = matchEditor(await editors());
    if (!editor || editor.state !== 'success' || editor.progress !== 'finish' || editor.upgrading)
      throw new Error('指定 Creator 安装未登记或未就绪');
    return editor;
  };
  const family = version?.startsWith('2.') ? '2d' : '3d';
  async function localTemplate() {
    const templateRoot = real(path.join(resourcesPath, 'templates'));
    const relative = templateRoot && path.relative(appPath, templateRoot);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
      return null;
    const template = path.join(templateRoot, family === '2d' ? 'hello-world' : 'hello-3d-world');
    const manifest = family === '2d' ? 'project.json' : 'package.json';
    const candidates = await send('lib-template:queryEditorTemplate', version);
    if (!Array.isArray(candidates)) throw new Error('Dashboard 未返回有效的模板列表');
    return candidates.some(item => same(item?.path, template)) &&
      fs.statSync(path.join(template, 'assets'), { throwIfNoEntry: false })?.isDirectory() &&
      fs.statSync(path.join(template, manifest), { throwIfNoEntry: false })?.isFile() ? template : null;
  }
  async function findProject(expectedPath) {
    const list = await send('lib-project:queryAll');
    function search(data, depth = 0) {
      if (!data || typeof data !== 'object' || depth > 5) return null;
      if (typeof data.path === 'string' &&
          (same(data.path, expectedPath) || typeof data.name === 'string' &&
            same(path.join(data.path, data.name), expectedPath))) return data;
      for (const item of Object.values(data)) {
        const found = search(item, depth + 1);
        if (found) return found;
      }
      return null;
    }
    return search(list);
  }
  if (action === 'hello-world-template') {
    await requireReadyEditor();
    const template = await localTemplate();
    return { available: Boolean(template) };
  }
  if (action === 'create') {
    let template, base;
    try {
      await requireReadyEditor();
      base = real(directory);
      if (!base || !/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('测试工程需要有效父目录和工程名');
      if (fs.lstatSync(path.join(base, name), { throwIfNoEntry: false }))
        return { created: false, reasonCode: 'destination_exists', reason: '工程目标路径已存在，请选择已有工程或修改工程名' };

      if (!onlineTemplate) {
        template = await localTemplate();
        if (!template) throw new Error('所选 Creator 安装缺少可用的本地 Hello World 模板');
      }

      // Dashboard's own creation flow checks the Creator license before generating.
      const license = req(path.join(dashboardRender, 'vue-component', 'license', 'license'));
      const { IProducts } = req(path.join(dashboardRender, 'editor-plugins', 'config'));
      const check = license.default || license;
      if (typeof check !== 'function' || IProducts?.Creator === undefined)
        throw new Error('Dashboard 工程创建前置检查不可用');
      let timer;
      try {
        const result = await Promise.race([
          Promise.resolve(check(IProducts.Creator)),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Dashboard 工程创建前置检查尚未完成')), 6500);
          }),
        ]);
        if (result === false) throw new Error('Dashboard 工程创建前置检查未通过');
      } finally { clearTimeout(timer); }
    } catch (error) {
      return { created: false, reason: error.message };
    }

    const destination = path.join(base, name);
    function creationRejected(reason) {
      if (fs.lstatSync(destination, { throwIfNoEntry: false }))
        throw new Error(reason + '，目标目录已出现，结果待核对');
      return { created: false, reason };
    }
    if (onlineTemplate) {
      const product = {
        version: 'unknown', editorVersion: version, image: onlineTemplate.image,
        name: { en: onlineTemplate.name }, url: onlineTemplate.url, uuid: onlineTemplate.id,
        detail: { tags: ['template'], projectUUID: onlineTemplate.projectId, projectType: family },
      };
      const options = { name, path: base, version, source: 'template', immediatelyOpen: false };
      const result = await invoke('lib-project:generateFromProduct', ['complete project', product, 'creator-api', options], 75000);
      if (result?.flag === 'fail') return creationRejected('Dashboard 创建 GI 工程失败（' + result.code + '）');
      if (result?.flag !== 'success') throw new Error('Dashboard 未回报 GI 工程创建结果');
    } else {
      const created = await invoke('lib-project:generate', [
        template, base, name, version, { projectType: family, source: 'template' },
      ], 18000);
      if (created === false) return creationRejected('Dashboard 未确认创建测试工程');
      if (created !== true) throw new Error('Dashboard 未回报工程创建结果');
    }
    await requireReadyEditor();
    if ((await findProject(destination))?.version !== version)
      throw new Error('Dashboard 未确认新建工程的版本登记');
    return { created: true, project: destination, template: onlineTemplate?.id ?? template };
  }
  if (action !== 'open') throw new Error('未知 Dashboard 请求');
  // Every outcome here precedes Project.open(), so it cannot mean an
  // unconfirmed Creator launch.
  let editor, profile, original, defaults;
  try {
    editor = await requireReadyEditor();
    let registered = await findProject(project);
    if (!registered) {
      if (requireRegistered) throw new Error('Dashboard 未登记本轮创建的工程');
      // Dashboard 2.2.2 的静默参数拼写为 slient。既有记录由查询命中，不重复导入。
      const issues = await send('lib-project:add', project, { version, slient: true });
      if (!Array.isArray(issues) || issues.length !== 0) throw new Error('Dashboard 拒绝登记工程');
      registered = await findProject(project);
    }
    if (!registered || registered.version !== version) throw new Error('Dashboard 工程登记的实际版本不匹配');

    profile = req('@base/electron-profile').load('global://editor.json');
    original = profile.get('launch_options', { type: 'current' });
    defaults = profile.get('launch_options', { type: 'deep' }) || '';
    if (typeof defaults !== 'string' ||
        /(?:^|\s)--(?:remote-debugging-(?:port|pipe|address)|build|compile)(?:=|\s|$)/.test(defaults))
      throw new Error('Dashboard 启动参数与本次 CDP 启动冲突');

  } catch (error) {
    return { accepted: false, reason: error.message };
  }

  try {
    const options = [defaults, ...portArgs].filter(Boolean).join(' ');
    profile.set('launch_options', options);
    if (profile.get('launch_options', { type: 'deep' }) !== options)
      return { accepted: false, reason: 'Dashboard 本次启动参数未生效' };
    const accepted = await globalThis.Dashboard.Project.open(project, editor, false);
    if (accepted !== true && accepted !== false) throw new Error('Dashboard 未回报 Creator 启动结果');
    return { accepted: accepted === true };
  } finally {
    if (original === undefined) profile.remove('launch_options');
    else profile.set('launch_options', original);
    if (!Object.is(profile.get('launch_options', { type: 'current' }), original))
      throw new Error('Dashboard 启动参数未恢复');
  }
}

async function projectPid(project) {
  try {
    const { pid } = JSON.parse(await readFile(join(project, 'temp', 'startup.json'), 'utf8'));
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch { return null; }
}

export function dashboardDriver(host, page, app, pid) {
  let queue = Promise.resolve();
  let uncertainStage;
  const dashboardRender = join(app.resourcesPath, 'cocos.asar', 'dashboard-render', 'dist');
  const request = (input, until, stage = 'dashboard') =>
    withDeadline(() => page.evaluate(dashboardRequest, input), until, stage);

  function serial(action, { closing = false } = {}) {
    const result = queue.then(() => {
      if (!closing && uncertainStage) {
        const operation = uncertainStage === 'project-create' ? '工程创建' : '启动';
        throw Object.assign(new LaunchError(uncertainStage, '上一条' + operation + '请求状态不明，请先核对现场'), {
          outcome: 'unknown',
        });
      }
      return action();
    });
    queue = result.catch(() => {});
    return result;
  }

  async function dispatch(stage, action) {
    try { return await action(); }
    catch (error) {
      uncertainStage = stage;
      const failure = error instanceof LaunchError ? error : new LaunchError(stage, error.message);
      throw Object.assign(failure, { outcome: 'unknown' });
    }
  }

  return {
    request, serial,
    async create(selected, destination, onlineTemplate, until, signal) {
      assertProjectCreationAllowed(signal);
      remaining(until, 'project-create');
      const result = await dispatch('project-create', async () => {
        const reply = await request({
          action: 'create', appPath: selected.appPath, executable: selected.executable, resourcesPath: selected.resourcesPath, version: selected.version,
          ...destination, dashboardRender, onlineTemplate,
        }, until, 'project-create');
        if (!reply.created) return reply;
        if (!host.samePath(reply.project, destination.project))
          throw new LaunchError('project-create', 'Dashboard 返回了不同的工程路径');
        const prepared = await readProject(reply.project, selected.version, { justCreated: true });
        if (!host.samePath(prepared.project, destination.project))
          throw new LaunchError('project-create', '创建后的工程路径与本轮目标不一致');
        return { ...reply, prepared };
      });
      if (!result.created)
        throw Object.assign(new LaunchError('project-create', result.reason || 'Dashboard 拒绝创建测试工程'), {
          reasonCode: result.reasonCode,
        });
      return result;
    },
    async launch(selected, { project, projectFlag }, { justCreated, until }) {
      const before = await host.processes();
      if (before.some(p => host.isExecutable(p, selected.executable) && host.hasProjectArgument(p, projectFlag, project)))
        throw new LaunchError('startup', '选定工程已有运行实例');
      const old = new Set(before.map(process => process.pid));
      remaining(until, 'startup');
      const result = await dispatch('dashboard', async () => {
        const reply = await request({
          action: 'open', appPath: selected.appPath, executable: selected.executable, version: selected.version, project, portArgs: cdpArgs,
          requireRegistered: justCreated,
        }, until);
        if (!reply.accepted) return reply;
        const process = await waitFor(async () => {
          const childPid = await projectPid(project);
          if (!childPid || old.has(childPid)) return null;
          const current = (await host.processes()).find(entry => entry.pid === childPid);
          if (!current) return null;
          if (!current.startedAt || current.parent !== pid || !host.isExecutable(current, selected.executable) ||
              !host.hasProjectArgument(current, projectFlag, project))
            throw new LaunchError('creator-identity', 'Dashboard 启动记录与目标进程不匹配');
          return current;
        }, until, 'startup');
        return { accepted: true, process };
      });
      if (!result.accepted) throw new LaunchError('startup', result.reason || 'Dashboard 拒绝打开所选工程');
      return result.process;
    },
  };
}

