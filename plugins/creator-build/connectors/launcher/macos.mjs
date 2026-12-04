import { execFile, spawn } from 'node:child_process';
import { access, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const cdpArgs = ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'];

export class LaunchError extends Error {
  constructor(stage, message) {
    super(message);
    this.name = 'LaunchError';
    this.stage = stage;
  }
}

export function deadline(timeoutMs = 45000) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('timeoutMs 必须大于零');
  return Date.now() + timeoutMs;
}

export function remaining(until, stage) {
  const ms = until - Date.now();
  if (ms <= 0) throw new LaunchError(stage, '等待超时');
  return ms;
}

export function withDeadline(action, until, stage) {
  const ms = remaining(until, stage);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new LaunchError(stage, '等待超时')), ms);
  });
  return Promise.race([Promise.resolve().then(action), timeout]).finally(() => clearTimeout(timer));
}

export async function waitFor(check, until, stage) {
  while (true) {
    remaining(until, stage);
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, Math.min(200, remaining(until, stage))));
  }
}

export async function readApp(input, kind) {
  if (process.platform !== 'darwin') throw new LaunchError('installation', '当前接入模块支持 macOS');
  if (typeof input !== 'string' || !isAbsolute(input)) throw new LaunchError('installation', '请选择绝对安装路径');
  const file = await realpath(input);
  let appPath = file;
  if (extname(file) !== '.app') {
    if (basename(dirname(file)) !== 'MacOS' || basename(dirname(dirname(file))) !== 'Contents')
      throw new LaunchError('installation', '需要 .app 或其 Contents/MacOS 可执行文件');
    appPath = dirname(dirname(dirname(file)));
  }
  const plist = join(appPath, 'Contents', 'Info.plist');
  const field = async key => (await exec('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist], { timeout: 3500 })).stdout.trim();
  const [identifier, version, executableName] = await Promise.all([
    field('CFBundleIdentifier'), field('CFBundleShortVersionString'), field('CFBundleExecutable'),
  ]);
  const expected = kind === 'dashboard' ? /^com\.cocos\.dashboard$/i : /^com\.cocos\.creator(?:3d)?$/i;
  if (!expected.test(identifier) || !version || !executableName || basename(executableName) !== executableName)
    throw new LaunchError('installation', '安装包类型或元数据不匹配');
  const executable = await realpath(join(appPath, 'Contents', 'MacOS', executableName));
  if (file !== appPath && file !== executable) throw new LaunchError('installation', '路径不是该安装包的主程序');
  await access(executable, constants.X_OK);
  return { appPath, executable, version };
}

export async function processes() {
  const { stdout } = await exec('/bin/ps', ['-axww', '-o', 'pid=,ppid=,lstart=,command='], {
    timeout: 4000, maxBuffer: 12 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' },
  });
  return stdout.split('\n').flatMap(line => {
    const row = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/);
    return row ? [{ pid: Number(row[1]), parent: Number(row[2]), startedAt: row[3], command: row[4] }] : [];
  });
}

export async function ownedProcess(owner) {
  if (!owner?.startedAt) throw new LaunchError('creator-identity', '缺少进程启动身份');
  const current = (await processes()).find(entry => entry.pid === owner.pid);
  if (!current || /<defunct>$/.test(current.command)) return null;
  if (current.startedAt !== owner.startedAt || current.command !== owner.command)
    throw new LaunchError('creator-identity', '进程身份已变化');
  return current;
}

export async function stopOwnedProcess(owner, until, stage = 'creator-close') {
  if (!await withDeadline(() => ownedProcess(owner), until, stage)) return;
  remaining(until, stage);
  try { process.kill(owner.pid, 'SIGTERM'); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
  await waitFor(() => withDeadline(async () => {
    const current = (await processes()).find(entry => entry.pid === owner.pid);
    return !current || current.startedAt !== owner.startedAt || /<defunct>$/.test(current.command);
  }, until, stage), until, stage);
}

export function isExecutable(process, executable) {
  return process.command === executable || process.command.startsWith(executable + ' ');
}

export function hasProjectArgument(process, flag, project) {
  return [flag + ' ' + project, flag + '=' + project].some(argument =>
    process.command.endsWith(' ' + argument) || process.command.includes(' ' + argument + ' '));
}

export async function spawnWithCdp(executable, args, cwd) {
  const child = spawn(executable, [...args, ...cdpArgs], { cwd, detached: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
  return child.pid;
}

export function parseLoopbackListeners(output) {
  return [...new Set(output.split('\n').flatMap(line => {
    const match = line.match(/^n(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})$/);
    return match && Number(match[2]) <= 65535 ? ['http://' + match[1] + ':' + match[2]] : [];
  }))];
}

export function ownWebSocket(url, endpoint) {
  try {
    const socket = new URL(url);
    return socket.protocol === 'ws:' && socket.host === new URL(endpoint).host && !socket.username && !socket.password;
  } catch {
    return false;
  }
}

export async function waitForOwnedCdp(pid, until) {
  if (!Number.isInteger(pid) || pid < 1) throw new LaunchError('cdp-endpoint', '启动进程身份无效');
  return waitFor(async () => {
    try { process.kill(pid, 0); }
    catch (error) { if (error.code === 'ESRCH') throw new LaunchError('startup', '应用在接入前退出'); throw error; }
    const { stdout } = await exec('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'], {
      timeout: 3300,
    }).catch(error => {
      if (error.code === 1 && !error.stderr?.trim()) return { stdout: '' };
      throw error;
    });
    const candidates = await Promise.all(parseLoopbackListeners(stdout).map(async endpoint => {
      try {
        const response = await fetch(endpoint + '/json/version', { redirect: 'error', signal: AbortSignal.timeout(700) });
        if (!response.ok) return null;
        const meta = await response.json();
        return meta['Protocol-Version'] && ownWebSocket(meta.webSocketDebuggerUrl, endpoint) ? endpoint : null;
      } catch { return null; }
    }));
    const found = candidates.filter(Boolean);
    if (found.length > 1) throw new LaunchError('cdp-endpoint', '该进程存在多个可连接的 CDP 端口');
    return found[0];
  }, until, 'cdp-endpoint');
}

