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

export function ownWebSocket(url, endpoint) {
  try {
    const socket = new URL(url);
    return socket.protocol === 'ws:' && socket.host === new URL(endpoint).host && !socket.username && !socket.password;
  } catch {
    return false;
  }
}

export async function findCdpEndpoint(endpoints) {
  const candidates = await Promise.all(endpoints.map(async endpoint => {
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
}
