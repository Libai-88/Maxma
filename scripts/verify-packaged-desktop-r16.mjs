#!/usr/bin/env bun
/**
 * 打包桌面端真机验收（R11–R16 收尾）：
 * 对官方 `build-desktop-portable.ps1` 产出的 portable ZIP 解压目录中的 `MaxmaHere.exe`
 * 直接启动（app.isPackaged=true、app.asar 内生产 main.cjs/preload.cjs、resources/maxma 后端）。
 *
 * 通过最小 CDP（仅 Runtime.evaluate / Page.captureScreenshot，不用 Network 域）驱动真实 UI：
 * - 插件启停（内置 deck、外部受信任插件、依赖冲突、不兼容隔离）；
 * - Supervisor：Browser Bridge 独立重启、后端手动重启、外部 taskkill 崩溃自动恢复；
 * - 双窗口（主窗口演示面板 + 生产 popout 演示窗口）统一读取与远程 patch 同步/冲突回执；
 * - 真实面板删除会话 + 打包内 bun.exe 直接查真实 SQLite 库验证清理与他会话保留；
 * - 真实 Chromium IndexedDB v1→v2 升级旧缓存读取。
 *
 * 用法：bun scripts/verify-packaged-desktop-r16.mjs <含 MaxmaHere.exe 的目录> [--keep]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP_DIR = path.resolve(process.argv[2] || process.env.PACKAGED_APP_DIR || "");
const KEEP = process.argv.includes("--keep") || process.env.KEEP_PACKAGED === "1";

if (!APP_DIR || APP_DIR === REPO || !fs.existsSync(path.join(APP_DIR, "MaxmaHere.exe"))) {
  throw new Error(`用法：bun scripts/verify-packaged-desktop-r16.mjs <解压后的应用目录，内含 MaxmaHere.exe>；当前 APP_DIR=${APP_DIR}`);
}
if (!fs.existsSync(path.join(APP_DIR, "resources", "app.asar")) || !fs.existsSync(path.join(APP_DIR, "resources", "maxma", "server.js"))) {
  throw new Error("目录不是有效的桌面安装/便携运行目录（缺 resources/app.asar 或 resources/maxma/server.js）");
}

const dataDir = path.join(APP_DIR, "data");
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-pkg-ws-"));
fs.writeFileSync(path.join(workspaceDir, "README.md"), "packaged r16 verification workspace\n", "utf8");

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
const apiPort = await getFreePort();
const cdpPort = await getFreePort();
const origin = `http://127.0.0.1:${apiPort}`;

// 清理上一次运行留下的便携 data（严格限定在 APP_DIR/data 内），并预置默认受信任插件目录。
if (path.resolve(dataDir).startsWith(path.resolve(APP_DIR) + path.sep)) {
  fs.rmSync(dataDir, { recursive: true, force: true });
}
const pluginsRoot = path.join(dataDir, "plugins");
const extDir = path.join(pluginsRoot, "pkg_ext", "sidecar");
fs.mkdirSync(extDir, { recursive: true });
const extManifest = {
  id: "pkg_ext", version: "1.0.0", apiVersion: 1, title: "安装包受信任扩展", description: "打包内受信任目录插件验证",
  scopes: ["sidecar", "backend"], capabilities: ["pkg_cap"], tools: ["pkg_echo_tool"],
};
fs.writeFileSync(path.join(pluginsRoot, "pkg_ext", "plugin.json"), JSON.stringify(extManifest), "utf8");
fs.writeFileSync(path.join(extDir, "index.mjs"), `
export default {
  manifest: ${JSON.stringify(extManifest)},
  registerTools(r) {
    r.register({ name: "pkg_echo_tool", label: "包内回声", description: "打包环境外部插件回声工具", parameters: { type: "object", properties: {} }, approval: "read",
      execute: async () => ({ content: [{ type: "text", text: "packaged-ok" }] }) });
  },
};
`, "utf8");
const badDir = path.join(pluginsRoot, "pkg_badver");
fs.mkdirSync(badDir, { recursive: true });
fs.writeFileSync(path.join(badDir, "plugin.json"), JSON.stringify({
  id: "pkg_badver", version: "9.0.0", apiVersion: 88, title: "包内不兼容插件", description: "版本校验验证",
  scopes: ["sidecar"], capabilities: ["pkg_bad_cap"],
}), "utf8");

const report = { ok: false, exe: path.join(APP_DIR, "MaxmaHere.exe"), checks: {}, failures: [], evidence: {} };
function check(name, ok, detail) {
  report.checks[name] = Boolean(ok);
  if (!ok) report.failures.push(`${name}: ${JSON.stringify(detail ?? null)?.slice(0, 800)}`);
  console.log(`${ok ? "✓" : "✗"} ${name}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WS 连接超时")), 10_000);
      this.ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      this.ws.addEventListener("error", (e) => { clearTimeout(timer); reject(new Error(`CDP WS 错误 ${e.message || ""}`)); }, { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      let msg;
      try { msg = JSON.parse(typeof event.data === "string" ? event.data : String(event.data)); } catch { return; }
      if (!msg.id || !this.pending.has(msg.id)) return;
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`CDP ${msg.error.message || "error"}`));
      else p.resolve(msg.result);
    });
    this.ws.addEventListener("close", () => {
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error("CDP WS closed")); }
      this.pending.clear();
    });
  }
  send(method, params = {}, timeoutMs = 25_000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) return reject(new Error("CDP WS 未连接"));
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP ${method} 超时`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async ev(fnOrExpr, arg) {
    const expression = typeof fnOrExpr === "function"
      ? `(${fnOrExpr.toString()})(${JSON.stringify(arg === undefined ? null : arg)})`
      : String(fnOrExpr);
    const res = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }, 30_000);
    if (res?.exceptionDetails) {
      throw new Error(`页面执行异常：${res.exceptionDetails.exception?.description || res.exceptionDetails.text || "unknown"}`);
    }
    return res?.result?.value;
  }
  close() {
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

async function findPageTarget(matchFn, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const list = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
      const target = (list || []).find((t) => t.type === "page" && matchFn(t.url || ""));
      if (target) return target;
    } catch { /* CDP 尚未就绪 */ }
    await sleep(400);
  }
  throw new Error("未找到匹配的 CDP 页面目标");
}

async function waitFor(label, fn, timeoutMs = 45_000, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch { /* retry */ }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label}（last=${JSON.stringify(last)?.slice(0, 400)}）`);
}

let cachedToken = "";
async function api(route, method = "GET", body, allowStatus = false) {
  const res = await fetch(origin + route, {
    method,
    headers: { "x-maxma-token": cachedToken, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!allowStatus && !res.ok) throw new Error(`${method} ${route} HTTP ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
  return { status: res.status, body: json };
}

function queryDbCounts(dbFile, sid, otherSid) {
  const script = `
const { Database } = require("bun:sqlite");
const db = new Database(process.env.QUERY_DB, { readonly: true });
const tables = ["materials","decks","session_decks","docs","objects","object_links","agent_runs","object_event_dedup"];
const out = { target: {}, other: {}, totalLinks: 0 };
for (const t of tables) {
  out.target[t] = db.query("SELECT count(*) c FROM " + t + " WHERE session_id = ?").get(process.env.QUERY_SID)?.c ?? -1;
  out.other[t] = db.query("SELECT count(*) c FROM " + t + " WHERE session_id = ?").get(process.env.QUERY_OTHER)?.c ?? -1;
}
db.close();
process.stdout.write(JSON.stringify(out));
`;
  const r = spawnSync(path.join(APP_DIR, "resources", "maxma", "bun.exe"), ["-e", script], {
    env: { ...process.env, QUERY_DB: dbFile, QUERY_SID: sid, QUERY_OTHER: otherSid },
    encoding: "utf8", timeout: 20_000,
  });
  if (r.status !== 0) throw new Error(`包内 bun 查询 SQLite 失败：${r.stderr}`);
  return JSON.parse(r.stdout.trim());
}

function processExePath(pid) {
  const r = spawnSync("powershell", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").ExecutablePath`], { encoding: "utf8", timeout: 15_000 });
  return (r.stdout || "").trim();
}

let appProc = null;
let appOut = "";
let mainCdp = null;
let popCdp = null;

async function main() {
  // 静态核验 app.asar 内确实包含 R16 Supervisor 与新 main.cjs，后端 server.js 含插件注册表路由。
  const requireDesktop = createRequire(path.join(REPO, "desktop", "package.json"));
  const asarMod = requireDesktop("@electron/asar");
  const asar = asarMod.default || asarMod;
  const asarList = asar.listPackage(path.join(APP_DIR, "resources", "app.asar"));
  const mainInAsar = asar.extractFile(path.join(APP_DIR, "resources", "app.asar"), "electron/main.cjs").toString("utf8");
  const preloadInAsar = asar.extractFile(path.join(APP_DIR, "resources", "app.asar"), "electron/preload.cjs").toString("utf8");
  check("asar_contains_runtime_supervisor_and_wiring",
    asarList.some((f) => f.replace(/\\/g, "/").endsWith("/electron/runtime-supervisor.cjs"))
      && mainInAsar.includes("runtime-supervisor.cjs") && preloadInAsar.includes("maxma:supervisor:restart"),
    { entries: asarList.length });
  const bundledServerJs = fs.readFileSync(path.join(APP_DIR, "resources", "maxma", "server.js"), "utf8");
  check("bundled_server_contains_plugin_registry_routes", bundledServerJs.includes("/api/plugin-registry") && bundledServerJs.includes("PLUGIN_API_INCOMPATIBLE"), null);

  const env = {
    ...process.env,
    MAXMA_API_PORT: String(apiPort),
    MAXMA_NO_MAGPIE: "1",
    MAXMA_PLUGIN_REGISTRY: "on",
    MAXMA_SUPERVISOR_BACKOFF_BASE_MS: "1200",
    MAXMA_SUPERVISOR_MAX_RESTARTS: "4",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  appProc = spawn(report.exe, [`--remote-debugging-port=${cdpPort}`, "--no-sandbox"], {
    cwd: APP_DIR, env, stdio: ["ignore", "pipe", "pipe"],
  });
  appProc.stdout.on("data", (c) => { appOut = (appOut + String(c)).slice(-30_000); });
  appProc.stderr.on("data", (c) => { appOut = (appOut + String(c)).slice(-30_000); });

  await waitFor("打包后端 /api/health 就绪", async () => (await fetch(`${origin}/api/health`)).ok, 120_000, 600);
  cachedToken = (await (await fetch(`${origin}/api/auth/token`)).json()).token;

  const s1 = (await api("/api/sessions", "POST", { cwd: workspaceDir })).body.session_id;
  const s2 = (await api("/api/sessions", "POST", { cwd: workspaceDir })).body.session_id;
  await api(`/api/sessions/${encodeURIComponent(s1)}/permission-mode`, "PUT", { permission_mode: "auto" });
  await api(`/api/sessions/${encodeURIComponent(s2)}/permission-mode`, "PUT", { permission_mode: "auto" });
  const m1 = (await api(`/api/materials?session_id=${s1}`, "POST", {
    kind: "text", title: "包内删除目标材料", source: "https://example.com/pkg-s1", content: "会话1的材料内容，删除后应清空。",
  })).body;
  await api(`/api/materials?session_id=${s2}`, "POST", {
    kind: "text", title: "包内保留对照材料", source: "https://example.com/pkg-s2", content: "会话2的对照材料，删除会话1后必须保留。",
  });
  const deckPut = (await api(`/api/docs/deck?session_id=${s1}`, "PUT", {
    payload: { id: "pkg-deck-1", title: "包内演示初稿", slides: [{ id: "s1", title: "初始标题" }] },
    baseRevision: null, runId: "run-pkg-deck-init",
  })).body;
  await api(`/api/docs/canvas?session_id=${s1}`, "PUT", {
    payload: { id: "pkg-canvas-1", elements: [{ id: "e1", type: "rect", x: 0, y: 0, width: 10, height: 10 }] },
    baseRevision: null, runId: "run-pkg-canvas-init",
  });
  report.evidence.sessionId = s1;
  report.evidence.controlSessionId = s2;
  report.evidence.materialId = m1.material?.id;
  report.evidence.deckObjectId = deckPut.receipt?.objectId;
  report.evidence.canvasObjectId = `canvas:${s1}`;
  report.evidence.initialRunIds = [deckPut.receipt?.runId, "run-pkg-canvas-init"];

  // 连接主窗口 CDP 并注入未捕获异常收集。
  const t1 = await findPageTarget((u) => u.startsWith(origin));
  mainCdp = new CdpClient(t1.webSocketDebuggerUrl);
  await mainCdp.connect();
  await mainCdp.ev(`window.__pkgUncaught = []; window.addEventListener('error', e => { if (e.message) window.__pkgUncaught.push(String(e.message)); }); window.addEventListener('unhandledrejection', e => window.__pkgUncaught.push(String(e.reason))); true;`);
  await mainCdp.ev((args) => {
    localStorage.setItem('maxma_session_id', args.sid);
    return true;
  }, { sid: s1 });
  try { await mainCdp.ev(`location.reload(); true;`); } catch { /* reload 会中断 evaluate */ }
  mainCdp.close();
  await sleep(2000);
  const t1b = await findPageTarget((u) => u.startsWith(origin));
  mainCdp = new CdpClient(t1b.webSocketDebuggerUrl);
  await mainCdp.connect();
  await mainCdp.ev(`window.__pkgUncaught = []; window.__pkgMarker = 'pkg-marker-' + Date.now(); window.addEventListener('error', e => { if (e.message) window.__pkgUncaught.push(String(e.message)); }); window.addEventListener('unhandledrejection', e => window.__pkgUncaught.push(String(e.reason))); true;`);

  const markerAtStart = await mainCdp.ev(() => window.__pkgMarker);

  // 真实 Chromium IndexedDB：手工建 v1 库并写无 schemaVersion 的旧记录，再升到 v2 验证不清库。
  const idbResult = await mainCdp.ev(async () => {
    const openV = (ver) => new Promise((resolve, reject) => {
      const req = ver === undefined ? indexedDB.open('maxma-decks') : indexedDB.open('maxma-decks', ver);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('decks')) db.createObjectStore('decks', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('open error'));
    });
    const existing = await openV(undefined);
    const initialVersion = existing.version;
    existing.close();
    // 全新测试配置目录中若已被应用预开为 v2，先清空本地缓存重建 v1（仅本地缓存，远端 docs 不受影响）。
    const del = indexedDB.deleteDatabase('maxma-decks');
    await new Promise((resolve, reject) => {
      del.onsuccess = () => resolve(true);
      del.onerror = () => reject(del.error || new Error('deleteDatabase error'));
      del.onblocked = () => reject(new Error('deleteDatabase blocked'));
    });
    const db1 = await openV(1);
    await new Promise((resolve, reject) => {
      const tx = db1.transaction('decks', 'readwrite');
      tx.objectStore('decks').put({ id: 'legacy-idb-v1', version: 1, revision: 7, title: 'V1旧演示', slides: [{ id: 'sl1' }] });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
    db1.close();
    const db2 = await openV(2);
    const rec = await new Promise((resolve, reject) => {
      const tx = db2.transaction('decks', 'readonly');
      const rq = tx.objectStore('decks').get('legacy-idb-v1');
      rq.onsuccess = () => resolve(rq.result || null);
      rq.onerror = () => reject(rq.error);
    });
    const names = Array.from(db2.objectStoreNames);
    db2.close();
    return { initialVersion, finalVersion: db2.version, recRevision: rec?.revision ?? null, recTitle: rec?.title ?? null, recHasSchemaVersionField: rec ? 'schemaVersion' in rec : false, names };
  }).catch((e) => ({ error: String(e) }));
  check("real_chromium_indexeddb_v1_to_v2_upgrade_preserves_records",
    idbResult.finalVersion === 2 && idbResult.recRevision === 7 && idbResult.recTitle === 'V1旧演示' && idbResult.names?.includes('decks') && !idbResult.error,
    idbResult);
  report.evidence.indexedDbUpgrade = idbResult;

  // 打开工作台 → 演示 Pane → 诊断抽屉。
  await waitFor("工作台渲染", async () => mainCdp.ev(() => Boolean(document.querySelector('aside[aria-label="工作台"]'))), 45_000);
  await mainCdp.ev(() => {
    const aside = document.querySelector('aside[aria-label="工作台"]');
    if (aside && (aside.inert || aside.getBoundingClientRect().width < 10)) document.querySelector('button[aria-label="工作台"]')?.click();
    return true;
  });
  await sleep(600);
  await mainCdp.ev(() => { document.querySelector('button[aria-label="添加工作台面板"]')?.click(); return true; });
  await sleep(300);
  await mainCdp.ev(() => { document.querySelector('[data-workbench-pane="deck"]')?.click(); return true; });
  await waitFor("演示 chip 出现", async () => mainCdp.ev(() => Boolean(document.querySelector('button[data-pane-chip="deck"]'))), 20_000);
  await mainCdp.ev(() => { document.querySelector('[data-runtime-diagnostics-open]')?.click(); return true; });
  await waitFor("诊断抽屉进程健康 ready", async () => mainCdp.ev(() => {
    const sec = document.querySelector('[data-process-health-section]');
    if (!sec || sec.getAttribute('data-transport-kind') !== 'local-ipc') return null;
    const rows = [...document.querySelectorAll('li[data-process-name]')];
    return rows.length === 4 && rows.every((r) => r.getAttribute('data-process-status') === 'ready') ? true : null;
  }), 45_000);

  const pluginDomInitial = await mainCdp.ev(() => ({
    deck: document.querySelector('li[data-plugin-id="deck"]')?.getAttribute('data-plugin-enabled'),
    ext: document.querySelector('li[data-plugin-id="pkg_ext"]')?.getAttribute('data-plugin-enabled'),
    bad: document.querySelector('li[data-plugin-id="pkg_badver"]')?.getAttribute('data-plugin-enabled'),
    badText: document.querySelector('li[data-plugin-id="pkg_badver"]')?.textContent || '',
  }));
  check("packaged_plugin_registry_builtins_external_and_incompatible",
    pluginDomInitial.deck === "true" && pluginDomInitial.ext === "true" && pluginDomInitial.bad === "false" && pluginDomInitial.badText.includes("PLUGIN_API_INCOMPATIBLE"),
    pluginDomInitial);

  // Supervisor 初始进程与真实后端可执行文件校验。
  const sup0 = await mainCdp.ev(async () => window.maxmaDesktop.supervisor.getHealth());
  const backendPid0 = sup0.processes.find((p) => p.name === "backend")?.pid;
  const backendExePath = processExePath(backendPid0);
  report.evidence.initialBackendPid = backendPid0;
  report.evidence.bundledBackendExe = backendExePath;
  check("packaged_supervisor_manages_real_bundled_bun_process",
    sup0.processes.length === 4 && sup0.processes.every((p) => p.status === "ready")
      && path.resolve(backendExePath).toLowerCase() === path.resolve(path.join(APP_DIR, "resources", "maxma", "bun.exe")).toLowerCase(),
    { sup0, backendExePath });

  // 插件启停：停用 deck → UI 移除与文档保护 → 启用恢复。
  await mainCdp.ev(() => { document.querySelector('[data-plugin-toggle="deck"]')?.click(); return true; });
  await waitFor("deck 停用完成", async () => (await mainCdp.ev(() => document.querySelector('li[data-plugin-id="deck"]')?.getAttribute('data-plugin-enabled'))) === "false", 15_000);
  const deckOffDoc = await api(`/api/docs/deck?session_id=${s1}`);
  const deckOffPut = await api(`/api/docs/deck?session_id=${s1}`, "PUT", { payload: { title: "x" }, baseRevision: deckPut.document?.revision }, true);
  await sleep(400);
  const deckOffUi = await mainCdp.ev(() => ({
    chip: Boolean(document.querySelector('button[data-pane-chip="deck"]')),
    marker: window.__pkgMarker,
  }));
  await mainCdp.ev(() => { document.querySelector('[data-plugin-toggle="deck"]')?.click(); return true; });
  await waitFor("deck 重新启用", async () => (await mainCdp.ev(() => document.querySelector('li[data-plugin-id="deck"]')?.getAttribute('data-plugin-enabled'))) === "true", 15_000);
  const deckOnPut = await api(`/api/docs/deck?session_id=${s1}`, "PUT", {
    payload: { id: "pkg-deck-1", title: "包内恢复后演示", slides: [{ id: "s1", title: "恢复后标题" }] },
    baseRevision: deckOffDoc.body.document.revision, runId: "run-pkg-after-enable",
  });
  const conflictRes = await api(`/api/docs/deck?session_id=${s1}`, "PUT", {
    payload: { title: "stale" }, baseRevision: 0, revision: 1,
  }, true);
  check("packaged_deck_plugin_toggle_and_sync_receipt",
    deckOffDoc.body.pluginDisabled === true && deckOffPut.status === 403 && !deckOffUi.chip
      && deckOnPut.status === 200 && deckOnPut.body.receipt?.runId === "run-pkg-after-enable"
      && Array.isArray(deckOnPut.body.receipt?.sourceRefs) && Boolean(deckOnPut.body.receipt?.object)
      && conflictRes.status === 409 && typeof conflictRes.body.error?.currentRevision === "number"
      && conflictRes.body.receipt?.conflict?.currentRevision === conflictRes.body.error?.currentRevision
      && ["conflict", "stale_revision"].includes(conflictRes.body.receipt?.conflict?.reason),
    { off: deckOffPut.status, on: deckOnPut.status, conflict: conflictRes.body });

  // 外部插件启停与依赖冲突反馈。
  await mainCdp.ev(() => { document.querySelector('[data-plugin-toggle="pkg_ext"]')?.click(); return true; });
  await waitFor("pkg_ext 停用", async () => (await mainCdp.ev(() => document.querySelector('li[data-plugin-id="pkg_ext"]')?.getAttribute('data-plugin-enabled'))) === "false", 15_000);
  const extOffTools = (await api("/api/tools")).body;
  await mainCdp.ev(() => { document.querySelector('[data-plugin-toggle="pkg_ext"]')?.click(); return true; });
  await waitFor("pkg_ext 启用", async () => (await mainCdp.ev(() => document.querySelector('li[data-plugin-id="pkg_ext"]')?.getAttribute('data-plugin-enabled'))) === "true", 15_000);
  const extOnTools = (await api("/api/tools")).body;
  await mainCdp.ev(() => { document.querySelector('[data-plugin-toggle="materials"]')?.click(); return true; });
  await waitFor("依赖冲突提示", async () => mainCdp.ev(() => Boolean(document.querySelector('[data-plugin-error]')?.textContent)), 15_000);
  const depUi = await mainCdp.ev(() => ({
    err: document.querySelector('[data-plugin-error]')?.textContent || '',
    matEnabled: document.querySelector('li[data-plugin-id="materials"]')?.getAttribute('data-plugin-enabled'),
  }));
  check("packaged_external_plugin_and_dependency_guard",
    !extOffTools.some((t) => t.name === "pkg_echo_tool") && extOnTools.some((t) => t.name === "pkg_echo_tool")
      && depUi.matEnabled === "true" && depUi.err.length > 0, depUi);

  // ── 双窗口：主窗口演示 + 生产 popout 演示窗口，统一读取与远程 patch 同步 ──
  await mainCdp.ev(() => { document.querySelector('[aria-label="关闭运行诊断"]')?.click(); return true; });
  await sleep(200);
  await mainCdp.ev(() => {
    const chip = document.querySelector('button[data-pane-chip="deck"]');
    if (chip) chip.click();
    return true;
  });
  await sleep(500);
  await mainCdp.ev(() => { document.querySelector('button[aria-label="独立窗口打开"]')?.click(); return true; });
  const popTarget = await findPageTarget((u) => u.includes("popout=1"), 30_000);
  popCdp = new CdpClient(popTarget.webSocketDebuggerUrl);
  await popCdp.connect();
  await popCdp.ev(`window.__popUncaught = []; window.addEventListener('error', e => { if (e.message) window.__popUncaught.push(String(e.message)); }); true;`);

  const patchRes = await api(`/api/docs/deck?session_id=${s1}`, "PUT", {
    payload: { id: "pkg-deck-1", title: "双窗同步标记标题", slides: [{ id: "s1", title: "同步页", elements: [{ id: "el-mark", type: "text", text: "R16-PKG-DUAL-SYNC-MARK", x: 60, y: 80, width: 760, height: 90, fontSize: 32 }] }] },
    baseRevision: deckOnPut.body.document.revision, runId: "run-pkg-dual-sync",
  });
  report.evidence.patchRunId = patchRes.body.receipt?.runId;
  report.evidence.patchRevision = patchRes.body.receipt?.revision;

  // 两窗口各自直接读统一 /api/docs 与 /api/objects，并检查真实演示面板 DOM 是否同步显示新标题。
  const dualRead = await Promise.all([
    mainCdp.ev(async ({ sid, t }) => {
      const doc = await fetch(`/api/docs/deck?session_id=${encodeURIComponent(sid)}`, { headers: { 'X-Maxma-Token': t } }).then((r) => r.json());
      const objs = await fetch(`/api/objects?session_id=${encodeURIComponent(sid)}`, { headers: { 'X-Maxma-Token': t } }).then((r) => r.json());
      return { rev: doc.document?.revision, textHasMark: document.body.innerText.includes('R16-PKG-DUAL-SYNC-MARK') || document.body.innerText.includes('双窗同步标记标题'), objsCount: (objs.objects || []).length, paneRev: document.querySelector('[data-deck-pane]')?.getAttribute('data-deck-revision'), paneSync: document.querySelector('[data-deck-pane]')?.getAttribute('data-deck-sync') };
    }, { sid: s1, t: cachedToken }),
    popCdp.ev(async ({ sid, t }) => {
      const doc = await fetch(`/api/docs/deck?session_id=${encodeURIComponent(sid)}`, { headers: { 'X-Maxma-Token': t } }).then((r) => r.json());
      const objs = await fetch(`/api/objects?session_id=${encodeURIComponent(sid)}`, { headers: { 'X-Maxma-Token': t } }).then((r) => r.json());
      return { rev: doc.document?.revision, textHasMark: document.body.innerText.includes('R16-PKG-DUAL-SYNC-MARK') || document.body.innerText.includes('双窗同步标记标题'), objsCount: (objs.objects || []).length, paneRev: document.querySelector('[data-deck-pane]')?.getAttribute('data-deck-revision'), paneSync: document.querySelector('[data-deck-pane]')?.getAttribute('data-deck-sync') };
    }, { sid: s1, t: cachedToken }),
  ]);
  let mainDomSynced = false;
  let popDomSynced = false;
  try {
    await waitFor("主窗口演示面板 DOM 同步远端 patch", async () => (await mainCdp.ev(() => document.body.innerText.includes('R16-PKG-DUAL-SYNC-MARK'))) ? true : null, 20_000);
    mainDomSynced = true;
  } catch { mainDomSynced = false; }
  try {
    await waitFor("popout 演示面板 DOM 同步远端 patch", async () => (await popCdp.ev(() => document.body.innerText.includes('R16-PKG-DUAL-SYNC-MARK'))) ? true : null, 20_000);
    popDomSynced = true;
  } catch { popDomSynced = false; }
  check("dual_window_unified_read_and_remote_patch_dom_sync",
    dualRead[0].rev === patchRes.body.receipt?.revision && dualRead[1].rev === patchRes.body.receipt?.revision
      && mainDomSynced && popDomSynced && dualRead[0].objsCount > 0 && dualRead[1].objsCount > 0,
    { dualRead, mainDomSynced, popDomSynced, rev: patchRes.body.receipt?.revision });
  report.evidence.dualWindowDom = { mainDomSynced, popDomSynced };

  // popout 窗口内发起旧 baseRevision 写 → 409 conflict 回执 currentRevision 正确且两窗口仍一致可读。
  const conflictInPop = await popCdp.ev(async ({ sid, t }) => {
    const r = await fetch(`/api/docs/deck?session_id=${encodeURIComponent(sid)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Maxma-Token': t },
      body: JSON.stringify({ baseRevision: 0, revision: 1, payload: { title: '冲突写入' } }),
    });
    const body = await r.json();
    return { status: r.status, body };
  }, { sid: s1, t: cachedToken });
  check("dual_window_conflict_receipt_from_second_window",
    conflictInPop.status === 409 && conflictInPop.body?.receipt?.conflict?.currentRevision === patchRes.body.receipt?.revision,
    conflictInPop);

  await popCdp.ev(`window.close(); true;`).catch(() => {});
  await sleep(800);
  popCdp.close();
  popCdp = null;

  // ── Supervisor：Browser Bridge 独立重启（UI 按钮） ──
  await mainCdp.ev(() => { document.querySelector('[data-runtime-diagnostics-open]')?.click(); return true; });
  await waitFor("抽屉重开", async () => mainCdp.ev(() => Boolean(document.querySelector('button[data-process-restart="browser"]'))), 15_000);
  const bCfgPath = path.join(dataDir, "api", "data", "browser-agent.json");
  const bStartedBefore = JSON.parse(fs.readFileSync(bCfgPath, "utf8")).started_at;
  await mainCdp.ev(() => { document.querySelector('button[data-process-restart="browser"]')?.click(); return true; });
  await waitFor("浏览器桥配置重写", async () => {
    try { return JSON.parse(fs.readFileSync(bCfgPath, "utf8")).started_at > bStartedBefore; } catch { return false; }
  }, 30_000);
  await sleep(800);
  const afterBrowser = await mainCdp.ev(async () => ({
    h: (await window.maxmaDesktop.supervisor.getHealth()).processes,
    marker: window.__pkgMarker,
  }));
  check("packaged_supervisor_browser_bridge_restart_isolated",
    afterBrowser.h.find((p) => p.name === "browser")?.status === "ready" && afterBrowser.h.find((p) => p.name === "backend")?.pid === backendPid0
      && afterBrowser.marker === markerAtStart, afterBrowser.h);

  // ── Supervisor：后端手动重启（UI 按钮，本地 IPC） ──
  await mainCdp.ev(() => { document.querySelector('button[data-process-restart="backend"]')?.click(); return true; });
  const afterManualRestart = await waitFor("手动重启后端新 pid ready", async () => {
    const h = await mainCdp.ev(async () => (await window.maxmaDesktop.supervisor.getHealth()).processes);
    const b = h.find((p) => p.name === "backend");
    return b && b.status === "ready" && b.pid !== backendPid0 ? { b, h } : null;
  }, 90_000, 600);
  await mainCdp.ev(() => { document.querySelector('[data-diagnostics-refresh]')?.click(); return true; });
  await sleep(1200);
  const afterManualPage = await mainCdp.ev(async ({ sid, t }) => {
    const doc = await fetch(`/api/docs/deck?session_id=${encodeURIComponent(sid)}`, { headers: { 'X-Maxma-Token': t } }).then((r) => r.json());
    const rows = [...document.querySelectorAll('li[data-process-name]')].map((li) => li.getAttribute('data-process-status'));
    return { marker: window.__pkgMarker, docTitle: doc.document?.payload?.title, rows, uncaught: window.__pkgUncaught };
  }, { sid: s1, t: cachedToken });
  check("packaged_supervisor_manual_backend_restart_via_ui",
    afterManualRestart.b.pid !== backendPid0 && afterManualPage.docTitle === "双窗同步标记标题"
      && afterManualPage.rows.length === 4 && afterManualPage.rows.every((s) => s === "ready"),
    { newPid: afterManualRestart.b.pid, afterManualPage });
  check('window_marker_survives_manual_restart', afterManualPage.marker === markerAtStart, { markerAfterManual: afterManualPage.marker, markerAtStart });

  // ── Supervisor：外部强制崩溃后端（taskkill）→ 自动退避恢复 ──
  const pidBeforeCrash = afterManualRestart.b.pid;
  const restartBeforeCrash = afterManualRestart.b.restartCount;
  spawnSync("taskkill", ["/pid", String(pidBeforeCrash), "/F"], { stdio: "ignore" });
  let sawRestarting = false;
  const crashRecovered = await waitFor("崩溃后端 Supervisor 自动拉起", async () => {
    const h = await mainCdp.ev(async () => (await window.maxmaDesktop.supervisor.getHealth()).processes);
    const b = h.find((p) => p.name === "backend");
    if (b && (b.status === "restarting" || b.status === "starting")) sawRestarting = true;
    return b && b.status === "ready" && b.pid !== pidBeforeCrash ? { b, h } : null;
  }, 90_000, 300);
  await sleep(1500);
  const postCrashHealth = await mainCdp.ev(async () => ({
    health: await fetch('/api/health').then((r) => r.ok).catch(() => false),
    marker: window.__pkgMarker,
    uncaught: window.__pkgUncaught,
  }));
  report.evidence.supervisorCrash = { pidBeforeCrash, newPid: crashRecovered.b.pid, restartCount: crashRecovered.b.restartCount, sawRestarting };
  check("packaged_supervisor_crash_auto_recovery_without_window_reload",
    crashRecovered.b.pid !== pidBeforeCrash && crashRecovered.b.restartCount > restartBeforeCrash
      && postCrashHealth.health === true && postCrashHealth.marker === markerAtStart,
    { crashResult: report.evidence.supervisorCrash, postCrashHealth });

  // ── 真实 UI 面板删除会话 + 包内 bun 直接查 SQLite 验证清理与对照会话保留 ──
  const dbFile = path.join(dataDir, "api", "data", "agent-store.db");
  const beforeDel = queryDbCounts(dbFile, s1, s2);
  check("pre_delete_sqlite_rows_seeded", beforeDel.target.materials > 0 && beforeDel.target.docs > 0 && beforeDel.other.materials > 0, beforeDel);

  await mainCdp.ev(() => {
    const btn = document.querySelector('button[aria-label="会话列表"]');
    btn?.click();
    return Boolean(btn);
  });
  await waitFor("会话列表抽屉打开", async () => mainCdp.ev(() => document.querySelectorAll('[data-session-drawer] [data-session-index]').length > 0), 20_000);
  const clickResult = await mainCdp.ev((sid) => {
    const row = document.querySelector(`[data-session-drawer] [data-session-id="${sid}"]`);
    const btn = row?.querySelector('button[aria-label^="删除会话"]');
    if (btn) btn.click();
    return { clicked: Boolean(btn), foundRow: Boolean(row), drawerIds: [...document.querySelectorAll('[data-session-drawer] [data-session-id]')].map((el) => el.getAttribute('data-session-id')) };
  }, s1);
  const clickedDelete = clickResult?.clicked === true;
  report.evidence.deleteClick = clickResult;
  await waitFor("删除确认弹窗出现", async () => mainCdp.ev(() => Boolean([...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '删除' && b.getClientRects().length > 0))), 10_000);
  await mainCdp.ev(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '删除' && b.getClientRects().length > 0);
    btn?.click();
    return Boolean(btn);
  });
  let lastDeleteDiag = null;
  let afterDeleteCheck = null;
  try {
    afterDeleteCheck = await waitFor("删除后后端与 SQLite 清理完成", async () => {
      const counts = queryDbCounts(dbFile, s1, s2);
      const s1Materials = (await api(`/api/materials?session_id=${s1}`, "GET", undefined, true)).body;
      const s2Materials = (await api(`/api/materials?session_id=${s2}`, "GET", undefined, true)).body;
      const s1MatArr = Array.isArray(s1Materials) ? s1Materials : (s1Materials?.materials || []);
      const s2MatArr = Array.isArray(s2Materials) ? s2Materials : (s2Materials?.materials || []);
      lastDeleteDiag = { target: counts.target, other: counts.other, s1MatCount: s1MatArr.length, s2MatCount: s2MatArr.length, clickedDelete, clickResult };
      return counts.target.materials === 0 && counts.target.docs === 0 && s1MatArr.length === 0 && s2MatArr.length >= 1
        ? { counts, clickedDelete, s2MatCount: s2MatArr.length } : null;
    }, 30_000);
  } catch (e) {
    const uiDiag = await mainCdp.ev(() => ({
      textSample: document.body.innerText.slice(-600),
      deleteButtons: [...document.querySelectorAll('button')].filter((b) => b.textContent.includes('删除')).map((b) => b.textContent.trim()),
    })).catch((err) => ({ evErr: String(err) }));
    report.failures.push(`delete_timeout_diag: ${JSON.stringify({ lastDeleteDiag, uiDiag })}`);
    throw e;
  }
  const zeroKeys = Object.entries(afterDeleteCheck.counts.target).filter(([, v]) => v !== 0);
  const localCleanup = await mainCdp.ev((sid) => ({
    localHasSessionCaches: Object.keys(localStorage).filter((k) => ((k.startsWith('maxma.deck.') && !k.startsWith('maxma.deck.deleted.')) || k.startsWith('maxmahere.design-canvas.v1:')) && k.includes(sid)),
    deletedTombstone: localStorage.getItem(`maxma.deck.deleted.${sid}`) === '1',
    drawerOpen: Boolean(document.querySelector('[data-session-drawer][data-presence-state="open"]')),
    bodyTextHasTitle: document.body.innerText.includes('包内删除目标材料'),
  }), s1);
  check("packaged_real_ui_session_delete_cleans_sqlite_keeps_other_session",
    clickedDelete && zeroKeys.length === 0 && afterDeleteCheck.counts.other.materials >= 1 && localCleanup.localHasSessionCaches.length === 0 && localCleanup.deletedTombstone,
    { zeroKeys, counts: afterDeleteCheck.counts, localCleanup });
  report.evidence.afterDeleteSqlite = afterDeleteCheck.counts;

  const finalUncaught = await mainCdp.ev(() => window.__pkgUncaught || []);
  check("packaged_no_uncaught_page_errors", finalUncaught.length === 0, finalUncaught);

  report.ok = report.failures.length === 0;
  console.log("PKG_REPORT_JSON=" + JSON.stringify(report));
}

main().catch((error) => {
  report.ok = false;
  report.failures.push(String(error?.stack || error));
  console.error("PKG_FATAL", error);
  console.log("PKG_REPORT_JSON=" + JSON.stringify(report));
  process.exitCode = 1;
}).finally(async () => {
  try { popCdp?.close(); mainCdp?.close(); } catch { /* ignore */ }
  if (appProc?.pid) {
    try { if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(appProc.pid), "/T", "/F"], { stdio: "ignore" }); else appProc.kill("SIGKILL"); } catch { /* ignore */ }
  }
  if (!fs.existsSync(path.join(APP_DIR, "resources", "maxma", "server.js"))) {
    // 兜底不动目录
  }
  fs.rmSync(path.join(APP_DIR, "debug.log"), { force: true });
  fs.rmSync(path.join(APP_DIR, "chrome_debug.log"), { force: true });
  // 清理测试运行写入的便携 data 目录，保持解压验证目录干净（日志证据已在 report/控制台）。
  if (!KEEP) {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 句柄延迟 */ }
  }
  try { fs.rmSync(workspaceDir, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(process.exitCode || (report.ok ? 0 : 1));
});
