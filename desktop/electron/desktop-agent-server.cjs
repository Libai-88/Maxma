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
  if (action === 'navigate_folder' && typeof args.folderPath === 'string') out.folderPath = args.folderPath;
  if (action === 'invoke' && typeof args.expectVisible === 'string') out.expectVisible = args.expectVisible;
  if (action === 'snapshot' && typeof args.exactName === 'string') out.exactName = args.exactName;
  if (typeof args.sinceSnapshot === 'boolean') out.sinceSnapshot = args.sinceSnapshot;
  if (typeof args.usePrefetch === 'boolean') out.usePrefetch = args.usePrefetch;
  if (typeof args.annotate === 'boolean') out.annotate = args.annotate;
  if (action === 'macro' && Array.isArray(args.steps)) {
    out.steps = args.steps.slice(0, 6).map((s) => { const sa = s && typeof s.action === 'string' ? s.action : ''; const c = cleanArgs(sa, s && typeof s === 'object' ? s : {}); c.action = sa; return c; });
  }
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

  const MACRO_STEP_ACTIONS = new Set(['focus', 'invoke', 'type', 'click', 'scroll', 'press', 'wait']);
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

  function macroReject(code, error, stepIndex = 0) {
    return { ok: false, code, error, stepIndex, completedSteps: 0, results: [], retryable: false };
  }

  async function runMacro(clean, args, mode) {
    const steps = Array.isArray(clean.steps) ? clean.steps : [];
    if (steps.length < 2 || steps.length > 4) return macroReject('invalid_args', '安全宏 steps 需 2–4 步');
    const macroWin = Number(args.expectedWindow || clean.expectedWindow || 0) || 0;

    // 第一步：整组预检（在执行任何动作前完成全部安全策略重算；不信任模型自报 riskLevel 洗白）
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      const sa = String(st.action || '');
      if (!MACRO_STEP_ACTIONS.has(sa)) {
        return macroReject('macro_step_forbidden', '宏第 ' + (i + 1) + ' 步动作不允许（仅限 focus/invoke/type/click/scroll/press/wait；open_app/payment/delete 等请拆单步审批）', i);
      }
      if (sa === 'press') {
        const keys = Array.isArray(st.keys) ? st.keys : [];
        if (!keys.length || keys.some((k) => /ctrl|alt|meta|win|command/i.test(String(k)))) {
          return macroReject('macro_step_forbidden', '宏内 press 禁止修饰键组合（Ctrl/Alt/Win 等），请拆单步执行', i);
        }
      }
      if ((sa === 'invoke' || sa === 'type') && !st.targetId) return macroReject('invalid_args', '宏内 ' + sa + ' 必须提供 targetId', i);
      if (sa === 'type' && !(typeof st.text === 'string' && st.text.length > 0)) return macroReject('invalid_args', '宏内 type 需要非空 text', i);
      if (sa === 'click') {
        const cLabel = st.targetId ? control.getCachedControl(st.targetId)?.name : '';
        if (!st.targetId || !cLabel || !Number.isFinite(st.x) || !Number.isFinite(st.y)) return macroReject('macro_step_forbidden', '宏内 click 需带缓存 label 的 targetId 且提供 x/y 坐标（建议优先 invoke）', i);
      }
      const saArgs = { ...st, permissionMode: mode };
      const cached = st.targetId ? control.getCachedControl(st.targetId) : null;
      const risk = classifyDesktopAction(sa, saArgs, cached?.name || '');
      if (risk.nativeConfirm || ['payment', 'delete', 'send'].includes(String(risk.risk))) {
        return macroReject('macro_step_high_risk', '宏第 ' + (i + 1) + ' 步被服务端判定为 ' + risk.risk + ' 风险（' + risk.reason + '），已整组拒绝，请拆为单步原生确认', i);
      }
      if (sa === 'wait' && Number(st.ms || 0) > 800) return macroReject('invalid_args', '宏内 wait 步 ms 不能超过 800', i);
    }

    // 第二步：串行执行，每步前与步骤间隔后均检查 physicalSeq 真人键鼠抢占
    const seq0 = control.getPhysicalSeq();
    const results = [];
    for (let i = 0; i < steps.length; i++) {
      if (control.getPhysicalSeq() !== seq0) {
        return { ok: false, code: 'physical_input_detected', error: '宏执行期间检测到真人键鼠输入，已停止后续步骤', completedSteps: i, results, retryable: false };
      }
      const st = steps[i];
      const stepArgs = { ...st, permissionMode: mode, ...(macroWin > 0 ? { expectedWindow: macroWin } : {}) };
      const r = await runAction(st.action, stepArgs);
      if (!r || r.ok === false) {
        return {
          ok: false, code: r?.code || 'macro_step_failed',
          error: r?.error || ('宏第 ' + (i + 1) + ' 步执行失败，后续步骤未执行'),
          completedSteps: i, stoppedAtStep: i, results, retryable: false,
        };
      }
      const d = r.data && typeof r.data === 'object' ? r.data : {};
      const brief = { step: i + 1, action: st.action, ok: true };
      for (const k of ['invoked', 'method', 'typed', 'pressed', 'clicked', 'waited', 'focused', 'scrolled']) if (d[k] !== undefined) brief[k] = d[k];
      results.push(brief);
      if (i < steps.length - 1) await sleepMs(80);
    }
    return { ok: true, data: { macroDone: true, completedSteps: steps.length, results } };
  }

  async function runAction(action, args) {
    const clean = cleanArgs(action, args);
    const mode = typeof args?.permissionMode === 'string' ? args.permissionMode : 'ask';
    if (mode === 'read-only' && !READ_ONLY_OK.has(action)) {
      return { ok: false, code: 'approval_denied', error: '当前会话为只读权限模式，禁止桌面点击/输入/按键/启动应用', retryable: false, hint: '如需执行请在会话设置切换权限模式。' };
    }
    if (action === 'macro') return runMacro(clean, args, mode);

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
          // usePrefetch 默认开：语音起说时 helper 已预取过前台快照，这里命中就直接复用（helper 侧做单次消费+时效/结构校验）
          data = await control.execute('snapshot', { hwnd: clean.hwnd || 0, maxControls: clean.maxControls || 96, excludePid: process.pid, sinceSnapshot: clean.sinceSnapshot !== false, usePrefetch: clean.usePrefetch !== false, ...(clean.exactName !== undefined ? { exactName: clean.exactName } : {}) }, 10_000);
          break;
        case 'screenshot':
          data = await control.execute('screenshot', { target: clean.target || 'screen', maxWidth: clean.maxWidth || 1400, hwnd: clean.hwnd || clean.expectedWindow || 0, annotate: clean.annotate === true }, 12_000);
          break;
        case 'focus':
          data = await control.execute('focus', { processName: clean.processName || '', title: clean.title || '', hwnd: clean.hwnd || clean.expectedWindow || 0 }, 8000);
          break;
        case 'navigate_folder':
          if (!clean.folderPath || clean.folderPath.length > 1024 || !Number.isSafeInteger(clean.expectedWindow) || clean.expectedWindow <= 0) {
            return { ok: false, code: 'invalid_args', error: 'navigate_folder 需要本地文件夹路径和有效的资源管理器窗口句柄', retryable: false };
          }
          data = await control.execute('navigate_folder', { folderPath: clean.folderPath, expectedWindow: clean.expectedWindow }, 8000);
          break;
        case 'invoke':
          data = await control.execute('invoke', { targetId: clean.targetId, expectedWindow: clean.expectedWindow || cached?.hwnd || 0, ...(clean.expectVisible !== undefined ? { expectVisible: clean.expectVisible } : {}) }, 10_000);
          break;
        case 'click': {
          // 两种用法：① 给 x、y（物理像素，老路径）② 只给 targetId（控件编号/id），由助手解析控件中心去点（截图标注 SoM 用法）
          const hasPoint = Number.isFinite(clean.x) && Number.isFinite(clean.y);
          if (!hasPoint && !clean.targetId) return { ok: false, code: 'invalid_args', error: 'click 必须提供有限数值 x、y（物理像素），或提供 targetId（用控件编号点中心）', retryable: false };
          data = await control.execute('click', {
            ...(hasPoint ? { x: clean.x, y: clean.y } : {}),
            ...(clean.targetId ? { targetId: clean.targetId } : {}),
            button: clean.button === 'right' ? 'right' : 'left',
            expectedWindow: clean.expectedWindow || (clean.targetId ? (cached?.hwnd || 0) : 0),
          }, 10_000);
          break;
        }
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
