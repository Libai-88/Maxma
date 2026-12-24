#!/usr/bin/env bun
/**
 * R16 插件化边界、Supervisor 与传输抽象真机验收。
 *
 * 真实 Electron 窗口 + 生产 preload（window.maxmaDesktop.supervisor 本地 IPC）+
 * 生产 RuntimeSupervisor（管理真实后端子进程与真实 browser-agent-server 回环服务）+
 * 当前源码后端 + 新构建前端 dist。
 *
 * 运行：bun scripts/verify-workbench-r16.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import crypto from "node:crypto";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROVIDER_ID = process.env.R16_PROVIDER || "magpie";
const MODEL_NAME = process.env.R16_MODEL || "auto/deepseek-v4.1-flash";
const KEEP_TEMP = process.env.KEEP_TEMP === "1";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r16-data-"));
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r16-ws-"));
const trustedDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r16-plugins-"));
fs.writeFileSync(path.join(workspaceDir, "README.md"), "R16 plugin boundary verification\n", "utf8");
const git = (...args) => execFileSync("git", args, { cwd: workspaceDir, encoding: "utf8", stdio: "pipe" });
git("init", "-b", "main");
git("config", "user.name", "Maxma Test");
git("config", "user.email", "r16@maxma.local");
git("add", "-A");
git("commit", "-m", "initial");

function seedProvider() {
  const sourceDir = path.join(REPO, "api", "data");
  const targetDir = path.join(dataDir, "api", "data");
  fs.mkdirSync(targetDir, { recursive: true });
  const yaml = Bun.YAML.parse(fs.readFileSync(path.join(sourceDir, "providers.yaml"), "utf8"));
  const entry = (yaml?.providers || []).find((item) => item.id === PROVIDER_ID && item.enabled !== false);
  if (!entry) throw new Error(`缺少渠道 ${PROVIDER_ID}`);
  fs.copyFileSync(path.join(sourceDir, "credential.key"), path.join(targetDir, "credential.key"));
  fs.writeFileSync(path.join(targetDir, "providers.yaml"), Bun.YAML.stringify({ providers: [{ ...entry, models: [MODEL_NAME] }] }), "utf8");
}
seedProvider();

function seedTrustedPlugins() {
  const helloDir = path.join(trustedDir, "hello_ext", "sidecar");
  fs.mkdirSync(helloDir, { recursive: true });
  const helloManifest = {
    id: "hello_ext", version: "1.2.0", apiVersion: 1, title: "受信任示例扩展", description: "R16 受信任目录插件验证",
    scopes: ["sidecar", "backend"], capabilities: ["hello_cap"], tools: ["ext_hello_tool"], permissions: ["read"],
  };
  fs.writeFileSync(path.join(trustedDir, "hello_ext", "plugin.json"), JSON.stringify(helloManifest), "utf8");
  fs.writeFileSync(path.join(helloDir, "index.mjs"), `
export default {
  manifest: ${JSON.stringify(helloManifest)},
  registerCapabilities(r) {
    r.register({ id: "hello_cap", title: "受信任示例能力", description: "外部插件贡献的能力描述", scope: "session", tools: ["ext_hello_tool"], objectTypes: [], permissions: ["read"], docsSkill: "maxma-runtime" });
  },
  registerTools(r) {
    r.register({ name: "ext_hello_tool", label: "示例回声", description: "外部插件 deferred 回声工具", parameters: { type: "object", properties: { text: { type: "string" } } }, approval: "read",
      execute: async (_id, p) => ({ content: [{ type: "text", text: JSON.stringify({ ok: true, text: String(p?.text || "hi") }) }] }) });
  },
  registerDocs(r) {
    r.register({ id: "hello_ext.guide", capabilityId: "hello_cap", title: "受信任示例文档", skill: "maxma-runtime", markdown: "# 受信任示例文档\\n保留来源与回执。" });
  },
};
`, "utf8");

  const futureDir = path.join(trustedDir, "future_ext");
  fs.mkdirSync(futureDir, { recursive: true });
  fs.writeFileSync(path.join(futureDir, "plugin.json"), JSON.stringify({
    id: "future_ext", version: "9.0.0", apiVersion: 99, title: "未来版本插件", description: "apiVersion 不兼容测试",
    scopes: ["sidecar"], capabilities: ["future_cap"], tools: ["future_tool"],
  }), "utf8");

  const crashDir = path.join(trustedDir, "crash_ext");
  fs.mkdirSync(crashDir, { recursive: true });
  fs.writeFileSync(path.join(crashDir, "plugin.json"), JSON.stringify({
    id: "crash_ext", version: "1.0.0", apiVersion: 1, title: "启动抛错插件", description: "隔离失败测试",
    scopes: ["sidecar"], capabilities: ["crash_cap"], tools: ["crash_tool"], entry: "index.mjs",
  }), "utf8");
  fs.writeFileSync(path.join(crashDir, "index.mjs"), `throw new Error("intentional r16 plugin boom");\n`, "utf8");
}
seedTrustedPlugins();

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
  if (!allowStatus && !res.ok) throw new Error(`${method} ${route} -> HTTP ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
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

const report = { ok: false, checks: {}, failures: [], budget: {}, evidence: {} };
function assertCheck(name, condition, detail) {
  report.checks[name] = Boolean(condition);
  if (!condition) report.failures.push(`${name}: ${JSON.stringify(detail ?? null)?.slice(0, 600)}`);
  console.log(`${condition ? "✓" : "✗"} ${name}`);
}

async function main() {
  port = await getFreePort();
  origin = `http://127.0.0.1:${port}`;
  const ctrlUrl = await startControlServer();
  const electronExe = path.join(REPO, "desktop", "node_modules", "electron", "dist", "electron.exe");

  driver = spawn(electronExe, [path.join(REPO, "scripts", "_workbench-r16-driver.cjs")], {
    cwd: REPO,
    env: {
      ...process.env,
      MAXMA_DATA_DIR: dataDir,
      DRIVE_PORT: String(port),
      DRIVE_DATA_DIR: dataDir,
      DRIVE_WORKSPACE: workspaceDir,
      DRIVE_TRUSTED_DIR: trustedDir,
      DRIVE_BUN_EXE: process.execPath,
      DRIVE_PROVIDER: PROVIDER_ID,
      DRIVE_MODEL: MODEL_NAME,
      DRIVE_CTRL_URL: ctrlUrl,
      DRIVE_CTRL_KEY: ctrlKey,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  driver.stdout.on("data", (c) => { driverOut = (driverOut + String(c)).slice(-20_000); });
  driver.stderr.on("data", (c) => { driverOut = (driverOut + String(c)).slice(-20_000); });

  const deadline = Date.now() + 110_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (driver.exitCode !== null) throw new Error(`Electron driver 提前退出：${driverOut.slice(-2000)}`);
    try {
      if ((await fetch(`${origin}/api/health`)).ok) { ready = true; break; }
    } catch { /* retry */ }
    await sleep(400);
  }
  if (!ready) throw new Error(`后端未就绪：${driverOut.slice(-2000)}`);

  const seedPath = path.join(dataDir, "r16-seed.json");
  while (!fs.existsSync(seedPath)) {
    if (Date.now() > deadline) throw new Error("未生成种子文件");
    await sleep(200);
  }
  const seed = JSON.parse(fs.readFileSync(seedPath, "utf8"));
  cachedToken = (await (await fetch(`${origin}/api/auth/token`)).json()).token;
  report.evidence = {
    sessionId: seed.sessionId, materialId: seed.materialId,
    deckObjectId: seed.deckId, canvasObjectId: seed.canvasId, deckRevision: seed.deckRevision, runIds: seed.runIds,
  };

  // ── 后端 REST 预检：内置、外部、不兼容、抛错隔离插件与工具/能力/文档 ──
  const reg = (await api("/api/plugin-registry")).body;
  const builtins = reg.plugins.filter((p) => p.builtin);
  assertCheck("nine_builtins_registered", builtins.length === 9 && builtins.every((p) => p.active), builtins.map((p) => p.id));
  const hello = reg.plugins.find((p) => p.id === "hello_ext");
  const future = reg.plugins.find((p) => p.id === "future_ext");
  const crash = reg.plugins.find((p) => p.id === "crash_ext");
  assertCheck("trusted_plugin_loaded", hello?.active === true && hello?.status === "loaded", hello);
  assertCheck("incompatible_plugin_rejected_clear_error",
    future?.status === "incompatible" && future?.error?.code === "PLUGIN_API_INCOMPATIBLE" && future?.error?.message.includes("apiVersion=99"),
    future);
  assertCheck("failing_plugin_isolated_without_crashing_core",
    crash?.status === "failed" && crash?.error?.code === "PLUGIN_LOAD_FAILED" && crash?.registered?.tools?.length === 0
      && builtins.every((p) => p.active), crash);

  const toolsBefore = (await api("/api/tools")).body;
  assertCheck("plugin_tool_default_deferred_and_failed_tool_excluded",
    toolsBefore.some((t) => t.name === "ext_hello_tool" && t.deferred === true) && !toolsBefore.some((t) => t.name === "crash_tool"),
    toolsBefore.filter((t) => String(t.name).includes("ext_") || String(t.name).includes("crash_")));

  const capsBefore = (await api("/api/capabilities/registry")).body.capabilities;
  assertCheck("plugin_capability_exposed_in_capability_registry",
    capsBefore.some((c) => c.id === "hello_cap" && c.availability === "available") && capsBefore.some((c) => c.id === "cowork") && capsBefore.some((c) => c.id === "docs"),
    capsBefore.map((c) => c.id));
  const helloDoc = (await api("/api/capability-docs/hello_cap")).body;
  assertCheck("plugin_capability_docs_readable", Boolean(helloDoc.capability?.id === "hello_cap" && helloDoc.markdown?.length > 50), Object.keys(helloDoc));
  assertCheck("plugin_registered_docs_exposed", hello?.registered?.docs?.some((d) => d.id === "hello_ext.guide"), hello?.registered?.docs);
  const healthBefore = (await api("/api/plugin-registry/health")).body.plugins;
  assertCheck("plugin_health_statuses", healthBefore.find((p) => p.id === "hello_ext")?.status === "healthy"
    && healthBefore.find((p) => p.id === "future_ext")?.status === "incompatible"
    && healthBefore.find((p) => p.id === "crash_ext")?.status === "failed", healthBefore.map((p) => [p.id, p.status]));

  // ── 等待页面与 preload IPC 就绪 ──
  await waitJs(() => Boolean(window.maxmaDesktop?.supervisor?.getHealth && window.__r16Test && document.querySelector("aside[aria-label=\"工作台\"]")), null, 60_000, "桌面桥与工作台就绪");
  const openResult = await js(() => {
    const aside = document.querySelector('aside[aria-label="工作台"]');
    if (aside && (aside.inert || aside.getBoundingClientRect().width < 10)) document.querySelector('button[aria-label="工作台"]')?.click();
    return true;
  });
  void openResult;
  await sleep(800);

  const initialHealth = await js(async () => window.maxmaDesktop.supervisor.getHealth());
  assertCheck("supervisor_ipc_local_initial_ready",
    initialHealth?.processes?.length === 4 && initialHealth.processes.every((p) => p.status === "ready"),
    initialHealth);
  const initialBackendPid = initialHealth.processes[0].pid;
  const initialWidths = await js(() => ({ aside: document.querySelector('aside[aria-label="工作台"]').getBoundingClientRect().width, loadCount: window.__r16WinLoadCount, wsCount: (window.__allWs || []).length }));

  // 打开诊断抽屉
  await js(() => { document.querySelector('[data-runtime-diagnostics-open]')?.click(); return true; });
  await waitJs(() => {
    const sec = document.querySelector('[data-process-health-section]');
    if (!sec || sec.getAttribute('data-transport-kind') !== 'local-ipc') return null;
    const rows = [...document.querySelectorAll('[data-process-health-list] li[data-process-name]')];
    return rows.length === 4 && rows.every((r) => r.getAttribute('data-process-status') === 'ready') ? true : null;
  }, null, 45_000, "抽屉内四类进程健康全 ready 且走 local-ipc");
  assertCheck("drawer_process_health_via_local_ipc", true);

  await waitJs(() => document.querySelectorAll('[data-plugin-id]').length === 12, null, 20_000, "插件列表显示全部已加载与拒绝插件");
  const drawerPluginState = await js(() => ({
    enabledCount: [...document.querySelectorAll('li[data-plugin-id]')].filter((li) => li.getAttribute('data-plugin-enabled') === 'true').length,
    futureText: document.querySelector('li[data-plugin-id="future_ext"]')?.textContent || '',
    crashText: document.querySelector('li[data-plugin-id="crash_ext"]')?.textContent || '',
  }));
  assertCheck("drawer_lists_plugin_states_and_errors", drawerPluginState.enabledCount === 10
    && drawerPluginState.futureText.includes('PLUGIN_API_INCOMPATIBLE') && drawerPluginState.crashText.includes('PLUGIN_LOAD_FAILED'), drawerPluginState);

  const screenshotPath = path.join(os.tmpdir(), "maxma-r16-drawer.png");
  await runCommand("screenshot", { path: screenshotPath });
  report.evidence.screenshot = screenshotPath;

  // ── 关闭抽屉 → 打开演示面板 → 重新打开抽屉并停用 deck ──
  await js(() => { document.querySelector('[aria-label="关闭运行诊断"]')?.click(); return true; });
  await sleep(200);
  await js(() => { document.querySelector('button[aria-label="添加工作台面板"]')?.click(); return true; });
  await sleep(300);
  await js(() => { document.querySelector('[data-workbench-pane="deck"]')?.click(); return true; });
  await waitJs(() => Boolean(document.querySelector('button[data-pane-chip="deck"]')), null, 15_000, "演示 chip 出现");
  await js(() => { document.querySelector('[data-runtime-diagnostics-open]')?.click(); return true; });
  await waitJs(() => Boolean(document.querySelector('[data-plugin-toggle="deck"]')), null, 15_000, "抽屉重新打开");

  await js(() => { document.querySelector('[data-plugin-toggle="deck"]')?.click(); return true; });
  await waitJs(() => document.querySelector('li[data-plugin-id="deck"]')?.getAttribute('data-plugin-enabled') === 'false', null, 15_000, "deck 插件已停用");

  const deckGetDisabled = await api(`/api/docs/deck?session_id=${encodeURIComponent(seed.sessionId)}`);
  const deckPutDisabled = await api(`/api/docs/deck?session_id=${encodeURIComponent(seed.sessionId)}`, "PUT", {
    payload: { id: "r16-deck-doc", title: "不应写入" }, baseRevision: seed.deckRevision,
  }, true);
  const toolsDeckDisabled = (await api("/api/tools")).body;
  const docsDeckDisabled = (await api(`/api/docs/canvas?session_id=${encodeURIComponent(seed.sessionId)}`)).body;
  assertCheck("disabled_deck_doc_unavailable_but_intact_and_write_blocked",
    deckGetDisabled.status === 200 && deckGetDisabled.body.pluginDisabled === true
      && deckGetDisabled.body.document.payload.title === "R16 插件边界演示"
      && deckPutDisabled.status === 403 && deckPutDisabled.body.error?.code === "PLUGIN_DISABLED"
      && !toolsDeckDisabled.some((t) => t.name === "deck_read") && toolsDeckDisabled.some((t) => t.name === "canvas_read")
      && !docsDeckDisabled.pluginDisabled,
    { get: deckGetDisabled.status, put: deckPutDisabled.status });

  await sleep(500);
  const afterDeckDisableUi = await js(() => ({
    deckChip: Boolean(document.querySelector('button[data-pane-chip="deck"]')),
    activeChip: document.querySelector('button[data-pane-chip][aria-selected="true"]')?.getAttribute('data-pane-chip') || null,
    selectedText: document.querySelector('aside[aria-label="工作台"] [role="tablist"]')?.getAttribute('aria-label') || '',
  }));
  await js(() => { document.querySelector('[aria-label="关闭运行诊断"]')?.click(); return true; });
  await sleep(150);
  await js(() => { document.querySelector('button[aria-label="添加工作台面板"]')?.click(); return true; });
  await sleep(250);
  const pickerWhileDisabled = await js(() => ({
    deckOption: Boolean(document.querySelector('[data-workbench-pane="deck"]')),
    canvasOption: Boolean(document.querySelector('[data-workbench-pane="canvas"]')),
  }));
  await js(() => { document.querySelector('button[aria-label="关闭面板列表"]')?.click(); return true; });
  assertCheck("disabled_deck_pane_removed_and_active_tab_fell_back",
    !afterDeckDisableUi.deckChip && afterDeckDisableUi.activeChip !== "deck" && !pickerWhileDisabled.deckOption && pickerWhileDisabled.canvasOption,
    { afterDeckDisableUi, pickerWhileDisabled });

  // 重新打开抽屉继续验证依赖冲突、hello_ext、重新启用 deck
  await js(() => { document.querySelector('[data-runtime-diagnostics-open]')?.click(); return true; });
  await waitJs(() => Boolean(document.querySelector('[data-plugin-toggle="materials"]')), null, 15_000, "抽屉打开");

  await js(() => { document.querySelector('[data-plugin-toggle="materials"]')?.click(); return true; });
  await waitJs(() => Boolean(document.querySelector('[data-plugin-error]')?.textContent), null, 15_000, "依赖冲突错误提示出现");
  const depConflictUi = await js(() => ({
    error: document.querySelector('[data-plugin-error]')?.textContent || '',
    materialsEnabled: document.querySelector('li[data-plugin-id="materials"]')?.getAttribute('data-plugin-enabled'),
  }));
  assertCheck("dependency_conflict_feedback_in_ui", depConflictUi.materialsEnabled === "true" && /依赖|research/.test(depConflictUi.error), depConflictUi);

  await js(() => { document.querySelector('[data-plugin-toggle="hello_ext"]')?.click(); return true; });
  await waitJs(() => document.querySelector('li[data-plugin-id="hello_ext"]')?.getAttribute('data-plugin-enabled') === 'false', null, 15_000, "hello_ext 停用");
  const toolsHelloOff = (await api("/api/tools")).body;
  await js(() => { document.querySelector('[data-plugin-toggle="hello_ext"]')?.click(); return true; });
  await waitJs(() => document.querySelector('li[data-plugin-id="hello_ext"]')?.getAttribute('data-plugin-enabled') === 'true', null, 15_000, "hello_ext 重新启用");
  const toolsHelloOn = (await api("/api/tools")).body;
  assertCheck("external_plugin_tool_follows_toggle", !toolsHelloOff.some((t) => t.name === "ext_hello_tool") && toolsHelloOn.some((t) => t.name === "ext_hello_tool"), {});

  await js(() => { document.querySelector('[data-plugin-toggle="deck"]')?.click(); return true; });
  await waitJs(() => document.querySelector('li[data-plugin-id="deck"]')?.getAttribute('data-plugin-enabled') === 'true', null, 15_000, "deck 插件重新启用");
  const deckReEnablePut = await api(`/api/docs/deck?session_id=${encodeURIComponent(seed.sessionId)}`, "PUT", {
    payload: { id: "r16-deck-doc", title: "R16 恢复后的演示", slides: [{ id: "s1", title: "恢复后页面" }] },
    baseRevision: seed.deckRevision, runId: "run-r16-deck-recover",
  });
  assertCheck("re_enabled_deck_restores_doc_write_and_receipt",
    deckReEnablePut.status === 200 && deckReEnablePut.body.receipt?.ok === true && deckReEnablePut.body.receipt?.runId === "run-r16-deck-recover",
    deckReEnablePut);
  report.evidence.recoveredDeckRevision = deckReEnablePut.body.receipt?.revision;
  report.evidence.recoveredDeckRunId = deckReEnablePut.body.receipt?.runId;

  // ── 本地 IPC 与回环 HTTP 同上层语义一致性（真实页面内取数对比） ──
  const parity = await js(async () => {
    const ipcRes = await window.maxmaDesktop.supervisor.getHealth();
    const tokenRes = await fetch('/api/auth/token').then((r) => r.json());
    const httpRes = await fetch('/api/process-health', { headers: { 'X-Maxma-Token': tokenRes.token } }).then((r) => r.json());
    const ipcList = ipcRes.processes || ipcRes;
    const httpList = httpRes.processes || [];
    return {
      sameNames: JSON.stringify(ipcList.map((p) => p.name)) === JSON.stringify(httpList.map((p) => p.name)),
      sameBackendPid: ipcList[0]?.pid === httpList[0]?.pid,
      bothReady: ipcList.every((p) => p.status === 'ready') && httpList.every((p) => p.status === 'ready'),
    };
  });
  assertCheck("local_ipc_and_loopback_http_same_health_view", parity.sameNames && parity.sameBackendPid && parity.bothReady, parity);

  // ── Browser Bridge 独立重启：不拖垮后端与窗口 ──
  const browserConfigPath = path.join(dataDir, "api", "data", "browser-agent.json");
  const browserStartedBefore = JSON.parse(fs.readFileSync(browserConfigPath, "utf8")).started_at;
  const backendPidBeforeBrowserRestart = (await js(async () => (await window.maxmaDesktop.supervisor.getHealth()).processes[0].pid));
  await js(() => { document.querySelector('button[data-process-restart="browser"]')?.click(); return true; });
  let browserRestarted = false;
  {
    const d = Date.now() + 45_000;
    while (Date.now() < d) {
      try {
        const cfg = JSON.parse(fs.readFileSync(browserConfigPath, "utf8"));
        if (cfg.started_at > browserStartedBefore) { browserRestarted = true; break; }
      } catch { /* 文件重写瞬间 */ }
      await sleep(200);
    }
  }
  await sleep(600);
  const afterBrowserRestart = await js(async () => ({
    health: (await window.maxmaDesktop.supervisor.getHealth()).processes,
    drawerOpen: Boolean(document.querySelector('[data-runtime-diagnostics-drawer]')),
  }));
  assertCheck("browser_bridge_restart_isolated_from_backend",
    browserRestarted && afterBrowserRestart.health[2]?.status === "ready"
      && afterBrowserRestart.health[0]?.pid === backendPidBeforeBrowserRestart && afterBrowserRestart.drawerOpen,
    afterBrowserRestart);

  // ── 后端手动重启（本地 IPC Supervisor）：后端子进程换新 pid，窗口不刷新、文档完整、WS 自动重连 ──
  const pidBeforeManual = await js(async () => (await window.maxmaDesktop.supervisor.getHealth()).processes[0].pid);
  await js(() => { document.querySelector('button[data-process-restart="backend"]')?.click(); return true; });
  const manualInfo = await js(async ({ oldPid, sessionId }) => {
    const start = Date.now();
    while (Date.now() - start < 90_000) {
      const h = (await window.maxmaDesktop.supervisor.getHealth()).processes;
      const b = h.find((p) => p.name === 'backend');
      if (b && b.status === 'ready' && b.pid && b.pid !== oldPid) {
        const t = (await fetch('/api/auth/token').then((r) => r.json())).token;
        const docRes = await fetch(`/api/docs/deck?session_id=${encodeURIComponent(sessionId)}`, { headers: { 'X-Maxma-Token': t } });
        const docBody = await docRes.json().catch(() => ({}));
        return {
          backend: b, all: h, loadCount: window.__r16WinLoadCount, wsCount: (window.__allWs || []).length,
          docOk: docRes.status === 200 && docBody?.document?.payload?.title === 'R16 恢复后的演示',
        };
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    return null;
  }, { oldPid: pidBeforeManual, sessionId: seed.sessionId }, 120_000);
  assertCheck("manual_backend_restart_via_ipc_new_pid_and_window_kept",
    Boolean(manualInfo) && manualInfo.loadCount === initialWidths.loadCount && manualInfo.backend.pid !== pidBeforeManual && manualInfo.docOk,
    { manualInfo: manualInfo ? { pid: manualInfo.backend.pid, restartCount: manualInfo.backend.restartCount, docOk: manualInfo.docOk } : null, pidBeforeManual });

  // 后端重启后再启用 drawer 进程行刷新并确认文档与 Canvas 正常、Browser Bridge 仍 ready
  await js(() => { document.querySelector('[data-diagnostics-refresh]')?.click(); return true; });
  await sleep(1000);
  const afterManualUi = await js(() => ({
    rows: [...document.querySelectorAll('li[data-process-name]')].map((li) => [li.getAttribute('data-process-name'), li.getAttribute('data-process-status')]),
    loadCount: window.__r16WinLoadCount,
  }));
  const docAfterManual = await api(`/api/docs/deck?session_id=${encodeURIComponent(seed.sessionId)}`);
  assertCheck("after_manual_restart_docs_intact_and_bridge_ready",
    afterManualUi.loadCount === initialWidths.loadCount && afterManualUi.rows.every(([, s]) => s === "ready")
      && docAfterManual.body.document?.payload?.title === "R16 恢复后的演示", { afterManualUi, title: docAfterManual.body.document?.payload?.title });

  // ── 意外崩溃（SIGKILL）自动恢复：Supervisor 指数退避拉起、自动换新 pid、窗口不重载 ──
  const pidBeforeCrash = manualInfo.backend.pid;
  const crashRestartBefore = manualInfo.backend.restartCount;
  const runtimeLabelBefore = await js(() => document.querySelector('[data-runtime-status]')?.getAttribute('data-runtime-status') || '');
  await js(async () => window.__r16Test.killBackend());

  const crashResult = await js(async (oldPid) => {
    const start = Date.now();
    let sawRestarting = false;
    while (Date.now() - start < 100_000) {
      const h = (await window.maxmaDesktop.supervisor.getHealth()).processes;
      const b = h.find((p) => p.name === 'backend');
      if (b && (b.status === 'restarting' || b.status === 'starting')) sawRestarting = true;
      if (b && b.status === 'ready' && b.pid && b.pid !== oldPid) {
        return { recovered: true, sawRestarting, pid: b.pid, restartCount: b.restartCount, loadCount: window.__r16WinLoadCount, elapsedMs: Date.now() - start };
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return { recovered: false, sawRestarting };
  }, pidBeforeCrash, 120_000);
  assertCheck("unexpected_crash_auto_recovers_without_desktop_quit_or_reload",
    crashResult.recovered && crashResult.pid !== pidBeforeCrash && crashResult.restartCount > crashRestartBefore && crashResult.loadCount === initialWidths.loadCount,
    crashResult);

  // WS 自动重连与 Runtime 状态恢复
  const wsRecovered = await waitJs((before) => {
    const ws = window.__allWs || [];
    if (ws.length <= before) return null;
    const open = ws.filter((s) => s.readyState === 1).length;
    return open >= 1 ? { total: ws.length, open } : null;
  }, initialWidths.wsCount, 45_000, "WS 重连后存在 open 连接").catch((e) => ({ error: String(e) }));
  const runtimeLabelAfter = await waitJs((before) => {
    const label = document.querySelector('[data-runtime-status]')?.getAttribute('data-runtime-status') || '';
    return label && label === before ? label : null;
  }, runtimeLabelBefore, 45_000, "Runtime 状态标签恢复").catch(() => null);
  assertCheck("ws_reconnected_and_runtime_label_restored", Boolean(wsRecovered?.open >= 1 && runtimeLabelAfter === runtimeLabelBefore), { wsRecovered, runtimeLabelAfter, runtimeLabelBefore });

  // 侧边栏结构未被新增插件面板撑大
  const finalWidths = await js(() => ({
    aside: document.querySelector('aside[aria-label="工作台"]').getBoundingClientRect().width,
    loadCount: window.__r16WinLoadCount,
    paneButtons: document.querySelectorAll('button[data-pane-chip]').length,
  }));
  assertCheck("workbench_sidebar_width_not_expanded", Math.abs(finalWidths.aside - initialWidths.aside) < 2 && finalWidths.loadCount === initialWidths.loadCount, { initialWidths, finalWidths });

  const stats = await runCommand("stats", {});
  report.evidence.consoleErrors = stats.consoleErrors;
  report.evidence.transientErrorSampleCount = (stats.transientErrors || []).length;
  assertCheck("no_unexpected_console_errors", stats.consoleErrors.length === 0, stats.consoleErrors);

  await runCommand("finish", {}, 30_000).catch(() => {});
  await sleep(1000);
  report.budgetNote = "模型 token 预算由 node scripts/check-token-budget.mjs 单独核验";
  report.ok = report.failures.length === 0;
  console.log("REPORT_JSON=" + JSON.stringify(report));
}

main().catch((error) => {
  report.failures.push(String(error?.stack || error));
  report.ok = false;
  console.error("FATAL", error);
  console.log("REPORT_JSON=" + JSON.stringify(report));
  process.exitCode = 1;
}).finally(async () => {
  killTree(driver);
  if (ctrlServer) try { ctrlServer.close(); } catch { /* ignore */ }
  if (!KEEP_TEMP && report.ok) {
    for (const dir of [dataDir, workspaceDir, trustedDir]) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 句柄释放延迟 */ }
    }
  } else {
    console.log(`TEMP_DIRS data=${dataDir} ws=${workspaceDir} plugins=${trustedDir}`);
  }
  process.exit(process.exitCode || (report.ok ? 0 : 1));
});
