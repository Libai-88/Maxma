/** 最小 Chrome DevTools Protocol 客户端（Node 22+ 原生 WebSocket，无第三方依赖）。 */
import net from 'node:net';

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}

export class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WS 连接超时')), 10_000);
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      this.ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP WS 错误')); }, { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)); } catch { return; }
      if (!msg.id || !this.pending.has(msg.id)) return;
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`CDP ${msg.error.message || 'error'}`));
      else p.resolve(msg.result);
    });
    this.ws.addEventListener('close', () => {
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('CDP WS closed')); }
      this.pending.clear();
    });
  }
  send(method, params = {}, timeoutMs = 25_000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) return reject(new Error('CDP WS 未连接'));
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP ${method} 超时`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async ev(fnOrExpr, arg, timeoutMs = 30_000) {
    const expression = typeof fnOrExpr === 'function' ? `(${fnOrExpr.toString()})(${JSON.stringify(arg === undefined ? null : arg)})` : String(fnOrExpr);
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, timeoutMs);
    if (res?.exceptionDetails) throw new Error(`页面执行异常：${res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'unknown'}`);
    return res?.result?.value;
  }
  async shot(filePath) {
    const fs = await import('node:fs');
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
  }
  close() { try { this.ws?.close(); } catch { } }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function findPageTarget(cdpPort, matchFn, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const list = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json()).catch(() => []);
    const page = list.find((t) => t.type === 'page' && matchFn(t));
    if (page?.webSocketDebuggerUrl) return page;
    await sleep(300);
  }
  throw new Error('CDP 页面目标发现超时');
}

export async function connectPage(cdpPort, matchFn, timeoutMs = 60_000) {
  const target = await findPageTarget(cdpPort, matchFn, timeoutMs);
  const c = new CdpClient(target.webSocketDebuggerUrl);
  await c.connect();
  return c;
}

export async function waitForEval(cdp, fnOrExpr, timeoutMs = 20_000, label = '条件') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await cdp.ev(fnOrExpr).catch(() => null);
    if (v) return v;
    await sleep(200);
  }
  throw new Error(`等待超时：${label}`);
}
