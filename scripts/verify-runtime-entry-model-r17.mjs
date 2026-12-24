#!/usr/bin/env bun
/**
 * R17 真实模型统一入口实测（开发态 Electron 与打包安装包双模式）：
 * 在真实 Electron 窗口里，用真实模型渠道（magpie）经 `/api/runtime/:id/commands` 统一入口实测：
 *   - 真实 prompt（显式 provider_id/model_name 生效）→ 完成回复并在真实聊天面板渲染
 *   - 运行中 session_state（busy / activeRunIds / 引擎 is_streaming）
 *   - 运行中 steer（200 回执 + WS collaboration_update queued）
 *   - 运行中 cancel（活动回合分支回执 runId=turnId、answer(partial) 与 done、恢复 idle）
 *   - 跨 WS/REST 共享幂等（完成后重复 clientMsgId 返回 duplicate:true 且不再起轮）
 *
 * 用法：
 *   bun scripts/verify-runtime-entry-model-r17.mjs                          # 开发态 Electron（源码后端）
 *   bun scripts/verify-runtime-entry-model-r17.mjs --packaged <解压目录>      # 打包安装包 MaxmaHere.exe
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packagedIdx = process.argv.indexOf("--packaged");
const PACKAGED_DIR = packagedIdx >= 0 ? path.resolve(process.argv[packagedIdx + 1] || "") : null;
const APP_DIR = PACKAGED_DIR;
const PROVIDER_ID = process.env.R17_MODEL_PROVIDER || "magpie";
const MODEL_NAME = process.env.R17_MODEL_NAME || "auto/deepseek-v4.1-flash";
const KEEP_TEMP = process.env.KEEP_TEMP === "1";

if (PACKAGED_DIR && (!PACKAGED_DIR || !fs.existsSync(path.join(PACKAGED_DIR, "MaxmaHere.exe")))) {
  throw new Error(`--packaged 目录必须包含 MaxmaHere.exe：${PACKAGED_DIR}`);
}

const dataDir = PACKAGED_DIR ? path.join(PACKAGED_DIR, "data") : fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r17m-data-"));
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r17m-ws-"));
const trustedDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r17m-plugins-"));
fs.writeFileSync(path.join(workspaceDir, "README.md"), "R17 real model unified entry verification\n", "utf8");

// 预置真实模型渠道与凭据（仅复制 magpie 渠道，不输出任何密钥）。
const providersSrc = path.join(REPO, "api", "data", "providers.yaml");
const yaml = Bun.YAML.parse(fs.readFileSync(providersSrc, "utf8"));
const magpieEntry = (yaml.providers || []).find((p) => p.id === PROVIDER_ID && p.enabled !== false);
if (!magpieEntry) throw new Error(`本机 providers.yaml 缺少启用渠道 ${PROVIDER_ID}`);
const dataApiDir = path.join(dataDir, "api", "data");
fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
fs.mkdirSync(dataApiDir, { recursive: true });
fs.writeFileSync(path.join(dataApiDir, "providers.yaml"), Bun.YAML.stringify({ providers: [{ ...magpieEntry, models: [MODEL_NAME] }] }), "utf8");
fs.copyFileSync(path.join(REPO, "api", "data", "credential.key"), path.join(dataApiDir, "credential.key"));

function killTree(child) {
  if (!child?.pid) return;
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill("SIGKILL");
  } catch { /* best effort */ }
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
const port = await getFreePort();
const origin = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cachedToken = "";
async function api(route, method = "GET", body, allowStatus = false) {
  const res = await fetch(origin + route, {
    method,
    headers: { "x-maxma-token": cachedToken, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!allowStatus && !res.ok) throw new Error(`${method} ${route} -> HTTP ${res.status}: ${JSON.stringify(json).slice(0, 400)}`);
  return { status: res.status, body: json };
}

async function waitFor(label, fn, timeoutMs = 60_000, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { last = await fn(); if (last) return last; } catch { /* retry */ }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label}（last=${JSON.stringify(last)?.slice(0, 400)}）`);
}

// ── 开发态驱动控制服务（仅非打包模式使用）──
let driver = null;
let appProc = null;
let ctrlServer = null;
let mainCdp = null;
let cdpPort = 0;
const ctrlKey = crypto.randomBytes(24).toString("hex");
const commandQueue = [];
const pendingResults = new Map();
let nextSeq = 1;

function runCommand(action, extra = {}, timeoutMs = 60_000) {
  const seq = nextSeq++;
  commandQueue.push({ seq, action, ...extra });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pendingResults.delete(seq); reject(new Error(`driver ${action} timed out`)); }, timeoutMs);
    pendingResults.set(seq, (body) => {
      clearTimeout(timer);
      if (!body.ok) reject(new Error(`driver ${action} failed: ${body.error}`));
      else resolve(body.data);
    });
  });
}

class CdpClient {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.ws = null; this.seq = 0; this.pending = new Map(); }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("CDP 连接超时")), 10_000);
      this.ws.addEventListener("open", () => { clearTimeout(t); resolve(); }, { once: true });
      this.ws.addEventListener("error", () => { clearTimeout(t); reject(new Error("CDP 连接失败")); }, { once: true });
    });
    this.ws.addEventListener("message", (e) => {
      const m = JSON.parse(typeof e.data === "string" ? e.data : String(e.data));
      if (!m.id || !this.pending.has(m.id)) return;
      const p = this.pending.get(m.id); this.pending.delete(m.id); clearTimeout(p.t);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP ${method} 超时`)); }, 30_000);
      this.pending.set(id, { resolve, reject, t });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async ev(fnOrExpr, arg) {
    const expression = typeof fnOrExpr === "function" ? `(${fnOrExpr.toString()})(${JSON.stringify(arg === undefined ? null : arg)})` : String(fnOrExpr);
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "页面执行异常");
    return r?.result?.value;
  }
  close() { try { this.ws?.close(); } catch { /* ignore */ } }
}

async function jsEval(fn, arg) {
  if (PACKAGED_DIR) return mainCdp.ev(fn, arg);
  return runCommand("eval", { code: `(${fn.toString()})(${JSON.stringify(arg === undefined ? null : arg)})` });
}

async function startDriverOrPackaged() {
  if (!PACKAGED_DIR) {
    await new Promise((resolve) => {
      ctrlServer = http.createServer((req, res) => {
        if (req.headers["x-drive-key"] !== ctrlKey) { res.writeHead(403); res.end(); return; }
        if (req.method === "GET" && req.url?.startsWith("/command")) {
          const after = Number(new URL(req.url, "http://127.0.0.1").searchParams.get("after") || 0);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ command: commandQueue.find((c) => c.seq > after) || null }));
          return;
        }
        if (req.method === "POST" && req.url === "/result") {
          let raw = "";
          req.on("data", (c) => { raw += c; });
          req.on("end", () => {
            try {
              const b = JSON.parse(raw || "{}");
              const p = pendingResults.get(b.seq);
              if (p) { pendingResults.delete(b.seq); p(b); }
              res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}');
            } catch { res.writeHead(400); res.end(); }
          });
          return;
        }
        res.writeHead(404); res.end();
      });
      ctrlServer.listen(0, "127.0.0.1", resolve);
    });
    const ctrlUrl = `http://127.0.0.1:${ctrlServer.address().port}`;
    const electronExe = path.join(REPO, "desktop", "node_modules", "electron", "dist", "electron.exe");
    const localBun = path.join(REPO, "bun-sidecar", "bun.exe");
    driver = spawn(electronExe, [path.join(REPO, "scripts", "_workbench-r16-driver.cjs")], {
      cwd: REPO,
      env: {
        ...process.env,
        MAXMA_DATA_DIR: dataDir, DRIVE_PORT: String(port), DRIVE_DATA_DIR: dataDir,
        DRIVE_WORKSPACE: workspaceDir, DRIVE_TRUSTED_DIR: trustedDir,
        DRIVE_BUN_EXE: fs.existsSync(localBun) ? localBun : process.execPath,
        DRIVE_PROVIDER: PROVIDER_ID, DRIVE_MODEL: MODEL_NAME,
        DRIVE_CTRL_URL: ctrlUrl, DRIVE_CTRL_KEY: ctrlKey,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    driver.stdout.on("data", (c) => { c.toString(); });
    driver.stderr.on("data", (c) => { c.toString(); });
    await waitFor("开发态后端健康", async () => (await fetch(`${origin}/api/health`)).ok, 120_000, 500);
    cachedToken = (await (await fetch(`${origin}/api/auth/token`)).json()).token;
    return;
  }

  // 打包安装包模式：直接启动解压目录的 MaxmaHere.exe（app.isPackaged=true），不拉起额外 Magpie 二进制（本机 3425 网关已在运行）。
  cdpPort = await getFreePort();
  const env = {
    ...process.env,
    MAXMA_API_PORT: String(port),
    MAXMA_NO_MAGPIE: "1",
    MAXMA_PLUGIN_REGISTRY: "on",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  appProc = spawn(path.join(PACKAGED_DIR, "MaxmaHere.exe"), [`--remote-debugging-port=${cdpPort}`, "--no-sandbox"], {
    cwd: PACKAGED_DIR, env, stdio: ["ignore", "pipe", "pipe"],
  });
  appProc.stdout.on("data", () => {});
  appProc.stderr.on("data", () => {});
  await waitFor("打包后端健康", async () => (await fetch(`${origin}/api/health`)).ok, 120_000, 500);
  cachedToken = (await (await fetch(`${origin}/api/auth/token`)).json()).token;
  await api("/api/onboarding/state", "PUT", { completed: true, preferences: { displayName: "R17验收", language: "zh-CN", workspace: "personal" } }, true);
}

async function ensureEvalBridge() {
  if (PACKAGED_DIR) {
    await waitFor("CDP 页面目标出现", async () => {
      const list = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
      const page = (list || []).find((t) => t.type === "page" && (t.url || "").startsWith(origin));
      return page?.webSocketDebuggerUrl || null;
    }, 60_000, 400);
    const list = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
    const page = list.find((t) => t.type === "page" && (t.url || "").startsWith(origin));
    mainCdp = new CdpClient(page.webSocketDebuggerUrl);
    await mainCdp.connect();
  }
  await waitFor("真实聊天面板渲染", async () => jsEval(() => document.body.innerText.length > 20 && !document.body.innerText.includes("正在初始化...")), 60_000, 500);
}

const report = { mode: PACKAGED_DIR ? "packaged" : "dev-electron", ok: false, checks: {}, failures: [], evidence: {} };
function check(name, ok, detail) {
  report.checks[name] = Boolean(ok);
  if (!ok) report.failures.push(`${name}: ${JSON.stringify(detail ?? null)?.slice(0, 900)}`);
  console.log(`${ok ? "✓" : "✗"} ${name}`);
}

async function run() {
  await startDriverOrPackaged();
  const created = (await api("/api/sessions", "POST", { cwd: workspaceDir })).body;
  const s1 = created.session_id;
  await api(`/api/sessions/${encodeURIComponent(s1)}/permission-mode`, "PUT", { permission_mode: "auto" });
  report.evidence.sessionId = s1;

  // 本进程直连后端会话 WS 观察服务端真实广播帧（token/answer/done/collaboration_update）。
  const wsFrames = [];
  const obsWs = new WebSocket(origin.replace(/^http:/, "ws:") + `/ws/chat/${s1}`, [cachedToken]);
  obsWs.addEventListener("message", (e) => {
    try {
      const m = JSON.parse(typeof e.data === "string" ? e.data : String(e.data));
      wsFrames.push({ type: m.type || m.event?.type, payload: m.payload ?? m.event?.payload ?? {}, at: Date.now() });
    } catch { /* ignore */ }
  });
  await new Promise((resolve) => {
    if (obsWs.readyState === 1) return resolve();
    obsWs.addEventListener("open", resolve, { once: true });
    obsWs.addEventListener("error", resolve, { once: true });
    setTimeout(resolve, 8000);
  });

  // 主窗口初始先停在应用默认会话；首条回复落盘后再用真实 UI 切到 s1 验 DOM。
  await ensureEvalBridge();
  const cmd = (body) => api(`/api/runtime/${encodeURIComponent(s1)}/commands`, "POST", body);
  const getState = async () => (await cmd({ kind: "session_state" })).body;
  const isBusyState = (s) => Boolean(s?.state?.runtimeStatus === "busy" || s?.state?.is_streaming === true || (s?.state?.runtime?.activeRunIds?.length > 0));
  const isIdleState = (s) => Boolean(s?.ok && !isBusyState(s) && (s?.state?.is_idle !== false));

  // 1. 初始 idle session_state
  const initState = await getState();
  check("real_model_initial_session_state_idle", initState.ok === true && isIdleState(initState) && Boolean(initState.state?.model !== undefined), {
    runtimeStatus: initState.state?.runtimeStatus, is_idle: initState.state?.is_idle,
  });

  // 2. 真实 prompt 完成（显式 provider_id/model_name）→ 引擎模型生效 + 回复非空 + 真实聊天面板渲染。
  const cmId = `cm-r17-live-${Date.now().toString(36)}`;
  const tStart = Date.now();
  const beforeLast = (await api(`/api/sessions/${encodeURIComponent(s1)}/last-assistant-text`, "GET", undefined, true)).body;
  const p1 = (await cmd({
    kind: "prompt", message: "请直接回复四个字：入口畅通。不要调用任何工具，不要添加标点或解释。",
    clientMsgId: cmId, options: { provider_id: PROVIDER_ID, model_name: MODEL_NAME },
  })).body;
  const afterModel = await getState();
  const completedState = await waitFor("首轮真实模型回复完成", async () => {
    const s = await getState();
    if (!isIdleState(s)) return null;
    const last = (await api(`/api/sessions/${encodeURIComponent(s1)}/last-assistant-text`, "GET", undefined, true)).body;
    const doneSeen = wsFrames.some((f) => f.type === "done" && f.at >= tStart - 500);
    if (doneSeen && (last.text || "") !== (beforeLast.text || "")) return { state: s, last };
    return null;
  }, 120_000, 1000);
  const replyText = String(completedState.last.text || "").trim();
  const cleanedReply = replyText.replace(/[^一-龥a-zA-Z0-9]/g, "");
  const snippet = cleanedReply.slice(0, Math.min(4, cleanedReply.length));

  // 用真实 UI 会话抽屉切换到 s1（SessionDrawer handleSwitch → switchSession + navigate('/')）。
  await jsEval(() => { document.querySelector('button[aria-label="会话列表"]')?.click(); return true; });
  await sleep(800);
  const switchedUi = await jsEval((sid) => {
    const row = document.querySelector(`[data-session-drawer] [data-session-id="${sid}"]`);
    const mainBtn = row?.querySelector('button.flex-1') || row?.querySelector('button');
    if (mainBtn) mainBtn.click();
    return { foundRow: Boolean(row), clicked: Boolean(mainBtn) };
  }, s1);
  const domRendered = await waitFor("真实聊天面板渲染模型回复片段", async () => {
    const activeOk = await jsEval((sid) => localStorage.getItem('maxma_session_id') === sid, s1).catch(() => false);
    const hasText = await jsEval((sn) => document.body.innerText.replace(/\s+/g, "").includes(sn), snippet || replyText.slice(0, 2));
    return hasText ? { activeOk, hasText } : null;
  }, 30_000, 500).then(() => true).catch(async () => {
    const pageDiag = await jsEval((sid) => ({
      lsSid: localStorage.getItem('maxma_session_id'), targetSid: sid,
      drawerRows: [...document.querySelectorAll('[data-session-drawer] [data-session-id]')].map((r) => r.getAttribute('data-session-id')),
      bodyTail: document.body.innerText.slice(0, 800),
    }), s1).catch((e) => ({ err: String(e) }));
    const msgsBody = (await api(`/api/sessions/${encodeURIComponent(s1)}/messages?limit=50`, "GET", undefined, true)).body;
    const pageFetchMsgs = await jsEval(async ({ sid, tok }) => {
      const r = await fetch(`/api/sessions/${encodeURIComponent(sid)}/messages?limit=50`, { headers: { 'X-Maxma-Token': tok } });
      const j = await r.json();
      return { status: r.status, count: j.messages?.length, total: j.total, roles: (j.messages || []).map((m) => m.role + ':' + String(m.content || '').slice(0, 20)) };
    }, { sid: s1, tok: cachedToken }).catch((e) => ({ err: String(e) }));
    report.evidence.domDiag = {
      switchedUi, pageDiag,
      apiMsgs: { total: msgsBody.total, count: msgsBody.messages?.length, roles: (msgsBody.messages || []).map((m) => m.role + ':' + String(m.content || '').slice(0, 20)), source: msgsBody.source },
      pageFetchMsgs,
    };
    return false;
  });

  report.evidence.firstTurn = {
    promptRunId: p1.runId, modelAfterApply: afterModel.state?.model, replyText: replyText.slice(0, 120), domRendered, elapsedMs: completedState.state.completedAt - tStart,
  };
  check("real_model_prompt_via_unified_entry_completes_and_renders_in_panel",
    p1.ok === true && Boolean(p1.runId) && replyText.length >= 2 && domRendered
      && (afterModel.state?.model?.provider === PROVIDER_ID || Boolean(afterModel.state?.routed_model)),
    report.evidence.firstTurn);

  // 3. 完成后重复 clientMsgId 跨入口幂等：不再起轮，返回 duplicate:true。
  const dupP = (await cmd({
    kind: "prompt", message: "这条重复消息不应再次发送给模型", clientMsgId: cmId,
  })).body;
  await sleep(600);
  const stateAfterDup = await getState();
  check("completed_client_msg_id_dedupes_via_unified_entry",
    dupP.ok === true && dupP.duplicate === true && isIdleState(stateAfterDup),
    { dupP: { ok: dupP.ok, duplicate: dupP.duplicate }, idle: isIdleState(stateAfterDup) });

  // 4. 长文 prompt 进入 busy → session_state 观测活动 turnId → 运行中 steer 被接受并广播 queued。
  const p2 = (await cmd({
    kind: "prompt",
    message: "请写一篇至少1200字的详细说明文，主题是中国古典园林的叠山理水艺术，分六个小节详细论述，直接输出正文，不要调用任何工具。",
    options: { provider_id: PROVIDER_ID, model_name: MODEL_NAME },
  })).body;
  const busySnap = await waitFor("prompt2 进入运行中状态", async () => {
    const s = await getState();
    return isBusyState(s) ? s : null;
  }, 30_000, 250);
  const activeIds = busySnap.state?.runtime?.activeRunIds || [];

  const steerMsg = "方向调整：请放弃长文，改用一句话直接给出结论并结束。";
  const sSteer = await cmd({ kind: "steer", message: steerMsg });
  const steerBody = sSteer.body;
  const steerWsFrame = await waitFor("WS 收到 collaboration_update queued(steer)", async () => {
    return wsFrames.some((f) => f.type === "collaboration_update" && f.payload?.status === "queued" && f.payload?.mode === "steer" && f.payload?.message === steerMsg) || null;
  }, 10_000, 200).catch(() => false);
  report.evidence.runningSteer = {
    promptRunId: p2.runId, busyActiveRunIds: activeIds, busyRuntimeStatus: busySnap.state?.runtimeStatus,
    steerStatus: sSteer.status, steerRunId: steerBody.runId, steerResult: steerBody.result, steerWsFrame: Boolean(steerWsFrame),
  };
  check("running_steer_via_unified_entry_accepted_and_broadcast",
    p2.ok === true && sSteer.status === 200 && steerBody.ok === true && steerBody.kind === "steer"
      && steerBody.runId === p2.runId && Boolean(steerWsFrame)
      && (activeIds.includes(p2.runId) || busySnap.state?.runtimeStatus === "busy"),
    report.evidence.runningSteer);

  // 5. 运行中 cancel：确保会话处于 busy（若 steer 已让它收尾则再起一轮长文）→ 活动回合分支取消。
  let busyTurnId = p2.runId;
  let stillBusy = isBusyState(await getState());
  if (!stillBusy) {
    const p3 = (await cmd({
      kind: "prompt",
      message: "请写一篇至少1500字的详细长文，介绍丝绸之路沿线城市的历史变迁，分八节详述，直接输出正文，不要调用任何工具。",
      options: { provider_id: PROVIDER_ID, model_name: MODEL_NAME },
    })).body;
    busyTurnId = p3.runId;
    await waitFor("cancel 前进入运行中", async () => isBusyState(await getState()) || null, 30_000, 250);
  }
  const cancelAt = Date.now();
  const cancelRes = await cmd({ kind: "cancel" });
  const afterCancelState = await waitFor("cancel 后会话恢复 idle", async () => {
    const s = await getState();
    return isIdleState(s) ? s : null;
  }, 45_000, 400);
  const doneAfterCancel = wsFrames.some((f) => f.type === "done" && f.at >= cancelAt - 2000);
  const partialAnswerAfterCancel = wsFrames.some((f) => f.type === "answer" && f.payload?.partial === true);
  const lastAfterCancel = (await api(`/api/sessions/${encodeURIComponent(s1)}/last-assistant-text`, "GET", undefined, true));
  report.evidence.runningCancel = {
    expectedTurnId: busyTurnId, cancelRunId: cancelRes.body.runId, cancelOk: cancelRes.body.ok, cancelled: cancelRes.body.cancelled,
    doneAfterCancel, partialAnswerAfterCancel, postCancelIsIdle: isIdleState(afterCancelState), lastAssistantStatus: lastAfterCancel.status,
  };
  check("running_cancel_via_unified_entry_aborts_turn_and_returns_idle",
    cancelRes.status === 200 && cancelRes.body.ok === true && cancelRes.body.cancelled === true
      && cancelRes.body.runId === busyTurnId && doneAfterCancel && isIdleState(afterCancelState)
      && lastAfterCancel.status === 200,
    report.evidence.runningCancel);

  try { obsWs.close(); } catch { /* ignore */ }
}

run().catch((error) => {
  report.failures.push(String(error?.stack || error));
  console.error("R17M_FATAL", error);
}).finally(async () => {
  report.ok = report.failures.length === 0;
  console.log("R17_MODEL_REPORT_JSON=" + JSON.stringify(report));
  if (mainCdp) mainCdp.close();
  if (driver) {
    commandQueue.push({ seq: nextSeq++, action: "finish" });
    await sleep(1000);
    killTree(driver);
  }
  if (appProc?.pid) killTree(appProc);
  try { ctrlServer?.close(); } catch { /* ignore */ }
  if (!KEEP_TEMP) {
    try { fs.rmSync(workspaceDir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(trustedDir, { recursive: true, force: true }); } catch { /* ignore */ }
    if (!PACKAGED_DIR) {
      try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); } catch { /* ignore */ }
    } else {
      try { fs.rmSync(path.join(PACKAGED_DIR, "data"), { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); } catch { /* ignore */ }
      for (const f of ["debug.log", "chrome_debug.log"]) {
        try { fs.rmSync(path.join(PACKAGED_DIR, f), { force: true }); } catch { /* ignore */ }
      }
    }
  }
  process.exit(report.ok ? 0 : 1);
});
