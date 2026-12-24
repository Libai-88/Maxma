/**
 * desktop-agent-server.cjs — 桌面控制给 sidecar 工具用的本机回环 HTTP 服务（§5.3 协议）。
 *
 * 安全结构复刻 browser-agent-server：只绑 127.0.0.1 随机口、32 字节 hex secret（0600 + pid 写盘、停止删文件）、
 * 动作白名单、64KB body 上限、request_id 60s 幂等缓存 + 参数哈希冲突拒绝。
 * 模型不可绕过两道底线：payment/delete 原生确认（物理鼠标）与 riskLevel/targetLabel 不可洗白（用缓存 UIA label）。
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { DESKTOP_ACTIONS, classifyDesktopAction, resolveOpenApp } = require('./desktop-policy.cjs');

const READ_ONLY_OK = new Set(['status', 'snapshot', 'screenshot', 'wait', 'stop']);
const TOOL_HTTP_TIMEOUT_MS = 20_000;

function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

function cleanArgs(action, args) {
  const out = {};
  if (!args || typeof args !== 'object') return out;
  const str = (k, max = 200) => { if (typeof args[k] === 'string') out[k] = args[k].slice(0, max); };
  const num = (k) => { if (typeof args[k] === 'number' && Number.isFinite(args[k])) out[k] = args[k]; };
  str('targetId', 64);
  str('targetLabel', 200);
  str('processName', 120);
  str('title', 200);
  str('button', 10);
  str('mode', 20);
  str('target', 20);
  str('riskLevel', 20);
  str('appName', 100);
  str('text', 4000);
  if (typeof args.sinceSnapshot === 'boolean') out.sinceSnapshot = args.sinceSnapshot;
  num('x'); num('y'); num('delta'); num('hwnd'); num('expectedWindow'); num('ms'); num('maxControls'); num('maxWidth');
  if (Array.isArray(args.keys)) out.keys = args.keys.slice(0, 4).map((k) => String(k).slice(0, 20));
  if (action === 'focus') { /* focus 用 processName/title/hwnd */ }
  return out;
}

function startDesktopAgentServer({ control, dataDir, logger = console, now = () => Date.now() }) {
  const secret = crypto.randomBytes(32).toString('hex');
  const configPath = path.join(dataDir, 'api', 'data', 'desktop-agent.json');
  const requests = new Map();
  const REQUEST_TTL_MS = 60_000;
  let server = null;

  function sendJson(res, status, obj) {
    if (res.writableEnded) return;
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'connection': 'close' });
    res.end(JSON.stringify(obj));
  }

  async function runAction(action, args) {
    const clean = cleanArgs(action, args);
    const mode = typeof args?.permissionMode === 'string' ? args.permissionMode : 'ask';
    if (mode === 'read-only' && !READ_ONLY_OK.has(action)) {
      return { ok: false, code: 'approval_denied', error: '当前会话为只读权限模式，禁止桌面点击/输入/按键/启动应用', retryable: false, hint: '如需执行请在会话设置切换权限模式。' };
    }

    if (action === 'status') {
      return { ok: true, data: { desktopControl: true, helperRunning: control.isRunning(), physicalSeq: control.getPhysicalSeq() } };
    }
    if (action === 'wait') {
      const seq0 = control.getPhysicalSeq();
      const ms = Math.max(50, Math.min(3000, Math.round(clean.ms || 500)));
      await new Promise((r) => setTimeout(r, ms));
      if (control.getPhysicalSeq() !== seq0) return { ok: false, code: 'physical_input_detected', error: '等待期间检测到真人键鼠输入，已停止后续步骤', retryable: false };
      return { ok: true, data: { waited: ms } };
    }
    if (action === 'stop') {
      await control.panicStop();
      return { ok: true, data: { stopped: true } };
    }

    const cached = clean.targetId ? control.getCachedControl(clean.targetId) : null;
    if ((action === 'invoke' || clean.targetId) && !cached && action === 'invoke') {
      return { ok: false, code: 'stale_target', error: 'targetId 不在最近快照中或助手已重启，请先 desktop_observe 获取新 id', retryable: false };
    }
    const risk = classifyDesktopAction(action, clean, cached?.name || '');
    if (risk.nativeConfirm && (risk.risk === 'payment' || risk.risk === 'delete' || (risk.risk === 'send' && mode !== 'ask'))) {
      const summary = `${risk.reason}；目标控件：「${cached?.name || clean.targetLabel || action}」，动作：${action}${clean.text ? `，输入内容摘要：${clean.text.slice(0, 80)}` : ''}`;
      try {
        const conf = await control.execute('confirm-native', { title: `Maxma 高危桌面操作确认（${risk.risk}）`, actionSummary: summary, kind: risk.risk }, 35_000);
        if (!conf?.approved) {
          return { ok: false, code: 'approval_denied', error: `原生确认未批准（${conf?.reason || 'denied'}），动作未执行`, retryable: false };
        }
      } catch (err) {
        return { ok: false, code: 'approval_denied', error: '原生确认超时或异常，动作未执行：' + (err.message || err), retryable: false };
      }
    }

    try {
      let data;
      switch (action) {
        case 'snapshot':
          data = await control.execute('snapshot', { hwnd: clean.hwnd || 0, maxControls: clean.maxControls || 96, excludePid: process.pid, sinceSnapshot: clean.sinceSnapshot !== false }, 10_000);
          break;
        case 'screenshot':
          data = await control.execute('screenshot', { target: clean.target || 'screen', maxWidth: clean.maxWidth || 1400, hwnd: clean.hwnd || clean.expectedWindow || 0 }, 12_000);
          break;
        case 'focus':
          data = await control.execute('focus', { processName: clean.processName || '', title: clean.title || '', hwnd: clean.hwnd || clean.expectedWindow || 0 }, 8000);
          break;
        case 'invoke':
          data = await control.execute('invoke', { targetId: clean.targetId, expectedWindow: clean.expectedWindow || cached?.hwnd || 0 }, 10_000);
          break;
        case 'click':
          if (!Number.isFinite(clean.x) || !Number.isFinite(clean.y)) return { ok: false, code: 'invalid_args', error: 'click 必须提供有限数值 x、y（物理像素）', retryable: false };
          data = await control.execute('click', { x: clean.x, y: clean.y, button: clean.button === 'right' ? 'right' : 'left', expectedWindow: clean.expectedWindow || 0 }, 10_000);
          break;
        case 'scroll':
          data = await control.execute('scroll', { ...(Number.isFinite(clean.x) ? { x: clean.x } : {}), ...(Number.isFinite(clean.y) ? { y: clean.y } : {}), delta: clean.delta || 120, expectedWindow: clean.expectedWindow || 0 }, 10_000);
          break;
        case 'type':
          if (typeof clean.text !== 'string' || !clean.text.length) return { ok: false, code: 'invalid_args', error: 'type 需要非空 text', retryable: false };
          data = await control.execute('type', { text: clean.text, ...(clean.targetId ? { targetId: clean.targetId } : {}), expectedWindow: clean.expectedWindow || 0 }, 22_000);
          break;
        case 'press':
          if (!Array.isArray(clean.keys) || !clean.keys.length) return { ok: false, code: 'invalid_args', error: 'press 需要 keys 数组', retryable: false };
          data = await control.execute('press', { keys: clean.keys, expectedWindow: clean.expectedWindow || 0 }, 10_000);
          break;
        case 'maximize':
        case 'restore':
          data = await control.execute(action, { hwnd: clean.hwnd || clean.expectedWindow || 0 }, 8000);
          break;
        case 'open_app': {
          const resolved = resolveOpenApp(clean.appName);
          if (!resolved.ok) return { ok: false, code: 'invalid_args', error: resolved.error, retryable: false };
          data = await control.execute('open_app', { exeName: resolved.target }, 10_000);
          break;
        }
        default:
          return { ok: false, code: 'invalid_action', error: `不支持的动作: ${action}`, retryable: false };
      }
      const extra = {};
      if (data && typeof data === 'object' && !data.data) extra.meta = { action, risk: risk.risk, expectedWindow: clean.expectedWindow || undefined };
      return { ok: true, data: data ?? {}, ...(extra.meta ? { meta: extra.meta } : {}) };
    } catch (err) {
      const code = typeof err?.code === 'string' ? err.code : 'command_failed';
      const hints = {
        outcome_unknown: '动作可能已生效也可能未生效：禁止自动重试！请先调 desktop_observe 观察真实屏幕状态再决定下一步。',
        stale_target: '控件已失效或位置变化，请先重新 desktop_observe 获取新 token。',
        window_changed: '前台窗口已切换，请先用 focus 切回目标窗口或重新 desktop_observe。',
        physical_input_detected: '检测到真人抢鼠标/键盘，已主动中止后续动作。',
        emergency_stopped: '已急停，请先 desktop_observe 观察现场。',
      };
      return { ok: false, code, error: String(err?.message || err).slice(0, 400), retryable: false, ...(hints[code] ? { hint: hints[code] } : {}) };
    }
  }

  const serverInstance = http.createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/execute') { sendJson(response, 404, { ok: false, code: 'invalid_action', error: 'not found' }); return; }
    if (request.headers['x-maxma-desktop-secret'] !== secret) { sendJson(response, 403, { ok: false, code: 'unauthorized', error: 'forbidden' }); return; }

    let body = '';
    let tooLarge = false;
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      if (tooLarge) return;
      body += chunk;
      if (body.length > 64 * 1024) {
        tooLarge = true;
        sendJson(response, 413, { ok: false, code: 'invalid_args', error: 'request body exceeds 64KB limit' });
        request.pause();
      }
    });
    request.on('end', () => {
      if (tooLarge) return;
      let payload;
      try { payload = JSON.parse(body || '{}'); } catch { sendJson(response, 400, { ok: false, code: 'invalid_args', error: 'invalid json' }); return; }
      const action = typeof payload?.action === 'string' ? payload.action : '';
      if (!DESKTOP_ACTIONS.has(action)) { sendJson(response, 400, { ok: false, code: 'invalid_action', error: `unknown action: ${action || '(empty)'}` }); return; }
      const requestId = typeof payload?.request_id === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(payload.request_id) ? payload.request_id : '';
      if (!requestId) { sendJson(response, 400, { ok: false, code: 'invalid_args', error: 'request_id 缺失或格式非法（8–128 位字母数字_-）' }); return; }

      const args = payload?.args && typeof payload.args === 'object' ? payload.args : {};
      const hash = sha256(action + ':' + canonicalJson(cleanArgs(action, args)) + ':' + String(args.permissionMode || 'ask'));
      const existing = requests.get(requestId);
      if (existing) {
        if (existing.hash !== hash) {
          sendJson(response, 200, { ok: false, code: 'invalid_args', error: 'request_id 已被不同参数的调用使用（参数冲突拒绝）', retryable: false });
          return;
        }
        existing.task.then((r) => sendJson(response, 200, r)).catch(() => sendJson(response, 200, { ok: false, code: 'outcome_unknown', error: 'cached task failed', retryable: false }));
        return;
      }

      const task = runAction(action, args).catch((err) => ({ ok: false, code: 'outcome_unknown', error: String(err?.message || err), retryable: false }));
      requests.set(requestId, { hash, task, at: now() });
      if (requests.size > 200) {
        const oldest = requests.keys().next().value;
        if (oldest) requests.delete(oldest);
      }
      const timer = setTimeout(() => requests.delete(requestId), REQUEST_TTL_MS);
      timer.unref?.();
      task.then((r) => sendJson(response, 200, r)).catch(() => sendJson(response, 200, { ok: false, code: 'outcome_unknown', error: 'execution error', retryable: false }));
    });
  });

  return {
    configPath,
    runAction, // 便于直接单测策略层（HTTP 路径由测试完整走一遍）
    start() {
      return new Promise((resolve, reject) => {
        serverInstance.once('error', reject);
        serverInstance.listen(0, '127.0.0.1', () => {
          serverInstance.removeListener('error', reject);
          serverInstance.on('error', (e) => logger.warn?.('[desktop-agent]', e?.message || e));
          server = serverInstance;
          const addr = server.address();
          fs.mkdirSync(path.dirname(configPath), { recursive: true });
          fs.writeFileSync(configPath, JSON.stringify({ version: 1, port: addr.port, secret, pid: process.pid, startedAt: now() }), { encoding: 'utf8', mode: 0o600 });
          resolve({ port: addr.port });
        });
      });
    },
    stop() {
      try { fs.rmSync(configPath, { force: true }); } catch { }
      requests.clear();
      if (server) {
        try { server.closeAllConnections?.(); } catch { }
        try { server.closeIdleConnections?.(); } catch { }
        try { server.close(); } catch { }
        server = null;
      }
    },
  };
}

module.exports = { startDesktopAgentServer };
