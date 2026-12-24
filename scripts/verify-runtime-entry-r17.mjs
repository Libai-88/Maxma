#!/usr/bin/env bun
/**
 * R17 统一运行时入口真实面板验收：
 * 复用 R16 通用 Electron 驱动（真实后端源码进程 + 真实窗口 + 生产 preload），
 * 通过 HTTP `/api/runtime/:sessionId/commands` 与 `/state`（不手动触发工具）驱动真实演示/画布面板。
 *
 * 运行：bun scripts/verify-runtime-entry-r17.mjs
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
const KEEP_TEMP = process.env.KEEP_TEMP === "1";
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r17-data-"));
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r17-ws-"));
const trustedDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r17-plugins-"));
fs.writeFileSync(path.join(workspaceDir, "README.md"), "R17 unified runtime entry verification\n", "utf8");

let driver = null;
let ctrlServer = null;
let cachedToken = "";
let driverOut = "";
let port = 0;
let origin = "";
const ctrlKey = crypto.randomBytes(24).toString("hex");
const commandQueue = [];
const pendingResults = new Map();
let nextSeq = 1;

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
    srv.listen(0, "127.0.0.1", () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function api(route, method = "GET", body, allowStatus = false) {
  const res = await fetch(origin + route, {
    method,
    headers: { "x-maxma-token": cachedToken, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(45_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!allowStatus && !res.ok) throw new Error(`${method} ${route} -> HTTP ${res.status}: ${JSON.stringify(json).slice(0, 400)}`);
  return { status: res.status, body: json };
}

function runCommand(action, extra = {}, timeoutMs = 120_000) {
  const seq = nextSeq++;
  commandQueue.push({ seq, action, ...extra });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingResults.delete(seq);
      reject(new Error(`driver ${action} timed out`));
    }, timeoutMs);
    pendingResults.set(seq, (body) => {
      clearTimeout(timer);
      if (!body.ok) reject(new Error(`driver ${action} failed: ${body.error}`));
      else resolve(body.data);
    });
  });
}

const js = (fn, arg, timeoutMs = 60_000) =>
  runCommand("eval", { code: `(${fn.toString()})(${JSON.stringify(arg === undefined ? null : arg)})` }, timeoutMs);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitJs(fn, arg, timeoutMs = 45_000, label = "条件") {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await js(fn, arg, 15_000);
      if (last) return last;
    } catch { /* retry */ }
    await sleep(300);
  }
  throw new Error(`等待超时：${label}（last=${JSON.stringify(last)?.slice(0, 300)}）`);
}

async function startControlServer() {
  await new Promise((resolve) => {
    ctrlServer = http.createServer((req, res) => {
      if (req.headers["x-drive-key"] !== ctrlKey) { res.writeHead(403); res.end(); return; }
      if (req.method === "GET" && req.url?.startsWith("/command")) {
        const after = Number(new URL(req.url, "http://127.0.0.1").searchParams.get("after") || 0);
        const command = commandQueue.find((item) => item.seq > after) || null;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ command }));
        return;
      }
      if (req.method === "POST" && req.url === "/result") {
        let raw = "";
        req.on("data", (c) => { raw += c; });
        req.on("end", () => {
          try {
            const body = JSON.parse(raw || "{}");
            const pending = pendingResults.get(body.seq);
            if (pending) { pendingResults.delete(body.seq); pending(body); }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
          } catch {
            res.writeHead(400); res.end();
          }
        });
        return;
      }
      res.writeHead(404); res.end();
    });
    ctrlServer.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${ctrlServer.address().port}`;
}

const report = { ok: false, checks: {}, failures: [], evidence: {} };
function check(name, condition, detail) {
  report.checks[name] = Boolean(condition);
  if (!condition) report.failures.push(`${name}: ${JSON.stringify(detail ?? null)?.slice(0, 800)}`);
  console.log(`${condition ? "✓" : "✗"} ${name}`);
}

async function main() {
  port = await getFreePort();
  origin = `http://127.0.0.1:${port}`;
  const ctrlUrl = await startControlServer();
  const electronExe = path.join(REPO, "desktop", "node_modules", "electron", "dist", "electron.exe");
  const bunExe = path.join(REPO, "bun-sidecar", "bun.exe");

  driver = spawn(electronExe, [path.join(REPO, "scripts", "_workbench-r16-driver.cjs")], {
    cwd: REPO,
    env: {
      ...process.env,
      MAXMA_DATA_DIR: dataDir,
      DRIVE_PORT: String(port),
      DRIVE_DATA_DIR: dataDir,
      DRIVE_WORKSPACE: workspaceDir,
      DRIVE_TRUSTED_DIR: trustedDir,
      DRIVE_BUN_EXE: fs.existsSync(bunExe) ? bunExe : process.execPath,
      DRIVE_PROVIDER: "",
      DRIVE_MODEL: "",
      DRIVE_CTRL_URL: ctrlUrl,
      DRIVE_CTRL_KEY: ctrlKey,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  driver.stdout.on("data", (c) => { driverOut = (driverOut + String(c)).slice(-20_000); });
  driver.stderr.on("data", (c) => { driverOut = (driverOut + String(c)).slice(-20_000); });

  const deadline = Date.now() + 110_000;
  while (Date.now() < deadline) {
    if (driver.exitCode !== null) throw new Error(`Electron driver 提前退出：${driverOut.slice(-2000)}`);
    try {
      if ((await fetch(`${origin}/api/health`)).ok) break;
    } catch { /* retry */ }
    await sleep(400);
  }
  const seedPath = path.join(dataDir, "r16-seed.json");
  while (!fs.existsSync(seedPath)) {
    if (Date.now() > deadline) throw new Error("未生成种子文件");
    await sleep(200);
  }
  const seed = JSON.parse(fs.readFileSync(seedPath, "utf8"));
  const sid = seed.sessionId;
  cachedToken = (await (await fetch(`${origin}/api/auth/token`)).json()).token;
  report.evidence.sessionId = sid;

  // 1. 统一 session_state：新路由与旧 /api/sessions/:id/state 都合并引擎状态与 Runtime 快照。
  const rtState = (await api(`/api/runtime/${encodeURIComponent(sid)}/state`)).body;
  const legacyState = (await api(`/api/sessions/${encodeURIComponent(sid)}/state`)).body;
  report.evidence.sessionState = {
    runtimeStatus: rtState.state?.runtimeStatus,
    revision: rtState.revision,
    legacyRuntimeSession: legacyState.runtime?.sessionId,
  };
  check("unified_session_state_merges_engine_and_runtime_snapshot",
    rtState.ok === true && rtState.kind === "session_state" && Boolean(rtState.state?.model || rtState.state?.session_id)
      && rtState.state?.runtime?.sessionId === sid && Boolean(rtState.state?.runtimeStatus)
      && legacyState.runtime?.sessionId === sid && legacyState.session_id === sid,
    report.evidence.sessionState);

  // 2. 打开工作台并挂载演示面板。
  await waitJs(() => Boolean(window.maxmaDesktop && document.querySelector('aside[aria-label="工作台"]')), null, 60_000, "工作台与桌面桥就绪");
  await js(() => {
    const aside = document.querySelector('aside[aria-label="工作台"]');
    if (aside && (aside.inert || aside.getBoundingClientRect().width < 10)) document.querySelector('button[aria-label="工作台"]')?.click();
    return true;
  });
  await sleep(400);
  await js(() => { document.querySelector('button[aria-label="添加工作台面板"]')?.click(); return true; });
  await sleep(250);
  await js(() => { document.querySelector('[data-workbench-pane="deck"]')?.click(); return true; });
  await waitJs(() => Boolean(document.querySelector('button[data-pane-chip="deck"]')), null, 20_000, "演示 chip 出现");
  await sleep(800);

  // 3. 统一入口 deck_command create → 真实 DeckPane 执行并写回 /api/docs/deck。
  const createRes = await api(`/api/runtime/${encodeURIComponent(sid)}/commands`, "POST", {
    kind: "deck_command",
    action: "create",
    args: {
      title: "R17统一入口演示",
      slides: [{ id: "sl-r17-1", title: "R17-PANEL-MARK", elements: [{ id: "el-r17", type: "text", text: "R17-PANEL-MARK", x: 60, y: 80, width: 700, height: 80, fontSize: 32 }] }],
    },
  });
  const deckId = createRes.body.result?.deckId;
  report.evidence.deckCreate = {
    runId: createRes.body.runId, revision: createRes.body.revision, deckId, objectId: `deck:${sid}`,
  };
  const domHasMarker = await waitJs(() => document.body.innerText.includes("R17-PANEL-MARK"), null, 20_000, "演示 DOM 渲染统一入口创建文本").then(() => true).catch(() => false);
  const storedDoc = (await api(`/api/docs/deck?session_id=${encodeURIComponent(sid)}`)).body;
  check("deck_command_create_via_unified_entry_executes_on_real_panel",
    createRes.status === 200 && createRes.body.ok === true && createRes.body.kind === "deck_command"
      && typeof createRes.body.runId === "string" && typeof createRes.body.revision === "number"
      && Array.isArray(createRes.body.materialIds) && Array.isArray(createRes.body.sourceRefs)
      && Boolean(deckId) && domHasMarker && storedDoc.document?.payload?.title === "R17统一入口演示",
    { deckCreate: report.evidence.deckCreate, domHasMarker, docTitle: storedDoc.document?.payload?.title, createBodyKeys: Object.keys(createRes.body) });

  // 4. surface_command 别名 read 读回同一面板演示文稿。
  const readRes = await api(`/api/runtime/${encodeURIComponent(sid)}/commands`, "POST", {
    kind: "surface_command", surface: "deck", action: "read", args: {},
  });
  check("surface_command_deck_read_alias_returns_live_panel_doc",
    readRes.status === 200 && readRes.body.ok === true && readRes.body.kind === "deck_command"
      && readRes.body.changed === false && JSON.stringify(readRes.body.result).includes(String(deckId)),
    { kind: readRes.body.kind, revision: readRes.body.revision, ok: readRes.body.ok });

  // 5. 统一入口 canvas_command read → 前端自动挂载画布面板并由真实画布控制器回执。
  const canvasRes = await api(`/api/runtime/${encodeURIComponent(sid)}/commands`, "POST", {
    kind: "canvas_command", action: "read", args: {},
  });
  const canvasChipVisible = await waitJs(() => Boolean(document.querySelector('button[data-pane-chip="canvas"]')), null, 20_000, "画布 chip 出现").then(() => true).catch(() => false);
  report.evidence.canvasRead = {
    runId: canvasRes.body.runId, revision: canvasRes.body.revision, canvasChipVisible,
    resultKeys: canvasRes.body.result && typeof canvasRes.body.result === "object" ? Object.keys(canvasRes.body.result).slice(0, 12) : [],
  };
  check("canvas_command_read_via_unified_entry_round_trips_real_canvas_panel",
    canvasRes.status === 200 && canvasRes.body.ok === true && canvasRes.body.kind === "canvas_command"
      && canvasRes.body.changed === false && canvasChipVisible
      && canvasRes.body.result && typeof canvasRes.body.result === "object",
    report.evidence.canvasRead);

  // 6. 错误与取消统一回执：空闲 steer 409 NOT_RUNNING、空 prompt 400、空闲 cancel 200。
  const steerIdle = await api(`/api/runtime/${encodeURIComponent(sid)}/commands`, "POST", { kind: "steer", message: "空闲转向" }, true);
  const emptyPrompt = await api(`/api/runtime/${encodeURIComponent(sid)}/commands`, "POST", { kind: "prompt", message: "  " }, true);
  const cancelIdle = await api(`/api/runtime/${encodeURIComponent(sid)}/commands`, "POST", { kind: "cancel" });
  check("unified_error_and_cancel_receipts_over_real_rest",
    steerIdle.status === 409 && steerIdle.body.ok === false && steerIdle.body.error?.code === "NOT_RUNNING"
      && emptyPrompt.status === 400 && emptyPrompt.body.error?.code === "INVALID_INPUT"
      && cancelIdle.status === 200 && cancelIdle.body.ok === true && cancelIdle.body.kind === "cancel",
    { steerIdle: steerIdle.status, emptyPrompt: emptyPrompt.status, cancelIdle: cancelIdle.body.ok });

  // 7. Runtime 事件回放能查到上述统一命令回执关联（按 runId 可追溯）。
  const replay = (await api(`/api/runtime/${encodeURIComponent(sid)}/events?after=0`)).body;
  const commandEvents = (replay.events || []).filter((e) => e.type === "runtime_command");
  const runIds = new Set(commandEvents.map((e) => e.runId));
  check("runtime_event_replay_contains_unified_command_envelopes",
    commandEvents.length >= 4 && runIds.has(createRes.body.runId) && runIds.has(canvasRes.body.runId),
    { count: commandEvents.length, kinds: commandEvents.map((e) => e.payload?.kind) });
}

main().catch((error) => {
  report.failures.push(String(error?.stack || error));
  console.error("R17_FATAL", error);
}).finally(async () => {
  report.ok = report.failures.length === 0;
  console.log("R17_REPORT_JSON=" + JSON.stringify(report));
  if (driver) {
    commandQueue.push({ seq: nextSeq++, action: "finish" });
    await sleep(1200);
    killTree(driver);
  }
  try { ctrlServer?.close(); } catch { /* ignore */ }
  if (!KEEP_TEMP) {
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); } catch { /* ignore */ }
    try { fs.rmSync(workspaceDir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(trustedDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  process.exit(report.ok ? 0 : 1);
});
