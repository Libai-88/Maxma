#!/usr/bin/env bun
/**
 * R15 工作台宿主、运行态与性能治理真机验收。
 * 真实 Electron（桌面 preload）+ 隔离后端 + 真实模型生成运行记录：
 * - 懒挂载、单主 WS、memo 隔离（切换不重挂载 DOM）；
 * - 运行记录/材料来源/revision 跨 Pane 一致显示；
 * - 远端 patch 按 revision 合并、无重复回执、P95 ≤ 300ms；
 * - 本地 Pane 切换 P95 ≤ 150ms；
 * - WS 断开后自动重连与状态恢复 P95 ≤ 2s；
 * - sessionTabs/宽度/顺序持久化不丢；诊断抽屉不挤压主区域。
 *
 * 运行：bun scripts/verify-workbench-r15.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROVIDER_ID = process.env.R15_PROVIDER || "magpie";
const MODEL_NAME = process.env.R15_MODEL || "auto/deepseek-v4.1-flash";
const BACKEND_PORT = Number(process.env.R15_BACKEND_PORT || 8198);
const ORIGIN = `http://127.0.0.1:${BACKEND_PORT}`;
const KEEP_TEMP = process.env.KEEP_TEMP === "1";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r15-data-"));
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r15-ws-"));
fs.writeFileSync(path.join(workspaceDir, "README.md"), "R15 workbench runtime verification\n", "utf8");
const git = (...args) => execFileSync("git", args, { cwd: workspaceDir, encoding: "utf8", stdio: "pipe" });
git("init", "-b", "main");
git("config", "user.name", "Maxma Test");
git("config", "user.email", "r15@maxma.local");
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

let backend = null;
let driver = null;
let ctrlServer = null;
let cachedToken = "";
let backendOut = "";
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

async function api(route, method = "GET", body) {
  const res = await fetch(ORIGIN + route, {
    method,
    headers: { "x-maxma-token": cachedToken, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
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

function p95(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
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
          const body = JSON.parse(raw || "{}");
          const pending = pendingResults.get(body.seq);
          if (pending) { pendingResults.delete(body.seq); pending(body); }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(404); res.end();
    });
    ctrlServer.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${ctrlServer.address().port}`;
}

const report = { ok: false, model: MODEL_NAME, failures: [], metrics: {}, checks: {}, consoleErrors: [] };

async function openWorkbenchIfClosed() {
  return js(async () => {
    const aside = document.querySelector('aside[aria-label="工作台"]');
    const closed = aside && (aside.inert || aside.style.width === '0px' || aside.getBoundingClientRect().width < 10);
    if (closed) {
      const btn = document.querySelector('button[aria-label="工作台"]');
      if (btn) btn.click();
    }
    return true;
  });
}

async function waitJs(fn, arg, timeoutMs = 30_000, label = "条件") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await js(fn, arg, 15_000);
      if (value) return value;
    } catch { /* retry */ }
    await sleep(300);
  }
  throw new Error(`等待超时：${label}`);
}

async function clickChipOrOpenPane(tab, label) {
  await js((t) => {
    const chip = document.querySelector(`button[data-pane-chip="${t}"]`);
    if (chip && chip.getAttribute('aria-selected') !== 'true') { chip.click(); return true; }
    if (chip && chip.getAttribute('aria-selected') === 'true') return true;
    document.querySelector('button[aria-label="添加工作台面板"]')?.click();
    return true;
  }, tab);
  if (!(await js((t) => Boolean(document.querySelector(`button[data-pane-chip="${t}"]`)), tab))) {
    await sleep(250);
    await js((lbl) => {
      const item = document.querySelector(`button[aria-label="打开面板：${lbl}"]`) || [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '').endsWith(`：${lbl}`));
      if (item) item.click();
    }, label);
  }
}

async function main() {
  const isolatedEnv = {
    ...process.env,
    MAXMA_DATA_DIR: dataDir,
    MAXMA_AGENT_STORE_DB: path.join(dataDir, "agent-store.db"),
    MAXMA_DOC_INDEX_DB: path.join(dataDir, "doc-index.db"),
    MAXMA_USER_SKILLS_DIR: path.join(dataDir, "skills"),
    MAXMA_BUNDLE_DIR: REPO,
    MAXMA_EXE_DIR: REPO,
    PI_CODING_AGENT_DIR: path.join(dataDir, "pi"),
    MAXMA_BUN_PORT: String(BACKEND_PORT),
    MAXMA_API_PORT: String(BACKEND_PORT),
    MAXMA_BUN_HOST: "127.0.0.1",
  };
  delete isolatedEnv.ELECTRON_RUN_AS_NODE;
  delete isolatedEnv.ELECTRON_NO_ATTACH_CONSOLE;

  backend = spawn(process.execPath, ["run", path.join(REPO, "bun-backend", "src", "server.ts")], {
    cwd: path.join(REPO, "bun-backend"),
    env: isolatedEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  backend.stdout.on("data", (c) => { backendOut = (backendOut + String(c)).slice(-120_000); });
  backend.stderr.on("data", (c) => { backendOut = (backendOut + String(c)).slice(-120_000); });

  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`${ORIGIN}/api/health`)).ok) break; } catch { /* retry */ }
    await sleep(300);
  }
  cachedToken = (await (await fetch(`${ORIGIN}/api/auth/token`)).json()).token;
  await api("/api/onboarding/state", "PUT", { completed: true, preferences: { displayName: "R15验收", language: "zh-CN", workspace: "personal" } });

  const created = await api("/api/sessions", "POST", { cwd: workspaceDir });
  const sessionId = created.body.session_id;
  report.sessionId = sessionId;
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/permission-mode`, "PUT", { permission_mode: "auto" });
  const preseed = await api(`/api/materials?session_id=${encodeURIComponent(sessionId)}`, "POST", {
    kind: "text",
    title: "R15 材料面板验证资料",
    source: "https://example.com/r15-source",
    content: "异步协作原则：把共识写下来，把响应时限说清楚。这条资料来自 example.com，用于验证材料面板显示来源。",
  });
  report.preseedMaterialId = preseed.body.material?.id;

  const ctrlUrl = await startControlServer();
  driver = spawn(path.join(REPO, "desktop", "node_modules", "electron", "dist", "electron.exe"), [path.join(REPO, "scripts", "_workbench-r15-driver.cjs")], {
    cwd: REPO,
    env: {
      ...isolatedEnv,
      DRIVE_BASE: ORIGIN,
      DRIVE_SESSION_ID: sessionId,
      DRIVE_PROVIDER: PROVIDER_ID,
      DRIVE_MODEL: MODEL_NAME,
      DRIVE_DATA_DIR: dataDir,
      DRIVE_CTRL_URL: ctrlUrl,
      DRIVE_CTRL_KEY: ctrlKey,
      DRIVE_DESKTOP_PRELOAD: path.join(REPO, "desktop", "electron", "preload.cjs"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  driver.stdout.on("data", (c) => { globalThis.__driverOut = ((globalThis.__driverOut || "") + String(c)).slice(-8_000); });
  driver.stderr.on("data", (c) => { globalThis.__driverErr = ((globalThis.__driverErr || "") + String(c)).slice(-8_000); });

  const failures = report.failures;

  // ── Phase 0：首屏懒挂载、状态条挂载位置、主 WS 唯一 ──
  await waitJs(() => Boolean(document.querySelector('[data-slot="composer"] textarea')), null, 40_000, "聊天输入框就绪");
  await openWorkbenchIfClosed();
  await waitJs(() => {
    const aside = document.querySelector('aside[aria-label="工作台"]');
    return Boolean(aside && !aside.inert && aside.getBoundingClientRect().width > 50 && document.querySelector('[data-runtime-strip="true"]'));
  }, null, 20_000, "工作台打开且顶部 Runtime 状态条可见");
  await sleep(1500);

  const initial = await js(() => {
    const aside = document.querySelector('aside[aria-label="工作台"]');
    const panes = [...document.querySelectorAll('[data-workbench-pane]')].map((n) => n.getAttribute('data-workbench-pane'));
    const myWs = (window.__allWs || []).filter((w) => w !== window.__testPatchWs && (w.readyState === 0 || w.readyState === 1) && String(w.url).includes('/ws/chat/'));
    return {
      panes,
      activeChip: document.querySelector('[data-workbench-pane-switcher="true"]')?.getAttribute('data-pane-chip') || null,
      stripInAside: Boolean(aside && aside.contains(document.querySelector('[data-runtime-strip="true"]'))),
      statusInStrip: Boolean(document.querySelector('[data-runtime-strip="true"] [data-runtime-status]')),
      headerWidth: document.querySelector('aside[aria-label="工作台"] > div')?.getBoundingClientRect().height || 0,
      mainWsCount: myWs.length,
      mainWsUrls: myWs.map((w) => w.url),
    };
  });
  report.checks.initial = initial;
  if (initial.panes.length !== 1) failures.push(`工作台首次打开加载了未访问 Pane：${JSON.stringify(initial.panes)}`);
  if (!initial.stripInAside || !initial.statusInStrip) failures.push("RuntimeStatusStrip 未挂载在工作台顶部或缺少 role=status 徽标");
  if (initial.mainWsCount !== 1) failures.push(`首屏同一会话存在多个活跃主 WS：${initial.mainWsCount}`);

  // ── Phase 1：真实模型回合生成 run/revision/runbook，验证跨 Pane 一致与保活不重置 ──
  await clickChipOrOpenPane("deck", "演示");
  await clickChipOrOpenPane("tasks", "任务与决策");
  await clickChipOrOpenPane("reasoning", "推理");

  await js(() => {
    const host = document.querySelector('aside[aria-label="工作台"]');
    window.__r15Refs = {
      host,
      chatRoot: host?.previousElementSibling || null,
      strip: document.querySelector('[data-runtime-strip="true"]'),
      reasoningShell: document.querySelector('[data-workbench-pane="reasoning"]'),
    };
  });

  const prompt = [
    "请帮我做两件事：",
    "1）先用 material_list 查一下本会话材料库，应该有一份标题带「R15 材料面板验证资料」的文字材料；",
    "2）在「演示」面板做一份简短的 2 页草稿《R15 状态同步验证》，第 1 页用上这份材料的要点，第 2 页写两条验证要点。",
    "需求已明确，不要再用 ask_user 问我。大纲确认卡正常发起（用户会点击确认）。不用导出 PPTX、不用 visual 检查，最后一两句话告诉我用到的 materialId 和 revision。",
  ].join("");
  console.log("[r15] 发送真实模型回合…");
  await runCommand("send_prompt", { text: prompt }, 120_000);

  // 回合期间监控长任务（高频事件是否阻塞主线程）
  await js(() => {
    window.__r15LongTasks = [];
    try {
      window.__r15LongObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.__r15LongTasks.push(Math.round(entry.duration));
      });
      window.__r15LongObserver.observe({ type: "longtask", buffered: false });
    } catch { /* longtask 不支持则忽略 */ }
  });
  await waitJs(() => {
    const stop = document.querySelector('[data-slot="composer"] button[aria-label="停止生成"], [data-slot="composer"] button[aria-label="停止命令"]');
    return !stop && Boolean(document.querySelector('[data-deck-pane="true"]'));
  }, null, 360_000, "模型演示回合结束且演示面板已生成");
  await sleep(2500);

  const deckRes = await api(`/api/docs/deck?session_id=${encodeURIComponent(sessionId)}`);
  const canonicalDeck = deckRes.body.document;
  const runsRes = await api(`/api/runs?session_id=${encodeURIComponent(sessionId)}&limit=30`);
  const apiRuns = runsRes.body.runs || [];
  report.checks.deckRevision = canonicalDeck?.revision ?? null;
  report.checks.apiRunsCount = apiRuns.length;

  // 切到演示面板核对 data-deck-revision 与统一文档一致
  await clickChipOrOpenPane("deck", "演示");
  const panelDeckRev = await waitJs((expectedRev) => {
    const el = document.querySelector('[data-deck-pane="true"]');
    if (!el) return null;
    const rev = Number(el.getAttribute('data-deck-revision'));
    return rev === expectedRev ? rev : null;
  }, canonicalDeck?.revision ?? -1, 20_000, "演示面板 data-deck-revision 与统一文档一致").catch(() => null);
  if (panelDeckRev !== canonicalDeck?.revision) {
    failures.push(`演示面板显示 revision(${panelDeckRev}) 与统一文档 revision(${canonicalDeck?.revision}) 不一致`);
  }

  // 切到任务中心核对 AgentRun 状态与 GET /api/runs 一致
  await clickChipOrOpenPane("tasks", "任务与决策");
  await sleep(1200);
  const taskRunRows = await js(() => [...document.querySelectorAll('[data-agent-run] [data-agent-run-id], [data-agent-runs] [data-agent-run-id]')].map((li) => ({
    runId: li.getAttribute('data-agent-run-id'),
    state: li.getAttribute('data-agent-run-state'),
  })));
  report.checks.taskRunRows = taskRunRows.slice(0, 5);
  if (!taskRunRows.length) failures.push("任务与决策面板未展示运行记录（data-agent-runs）");
  for (const row of taskRunRows) {
    const match = apiRuns.find((r) => (r.runId || r.id) === row.runId);
    if (!match || match.state !== row.state) failures.push(`任务面板 run 状态不一致：${JSON.stringify(row)} vs API ${match?.state}`);
  }

  // 材料面板：来源域名与研究引用信息
  await clickChipOrOpenPane("materials", "资料");
  await sleep(1200);
  const matCheck = await js((mid) => {
    const card = document.querySelector(`[data-material-id="${mid}"]`);
    return {
      exists: Boolean(card),
      source: card?.getAttribute('data-material-source') || '',
      text: card?.innerText || '',
      headerSync: document.querySelector('[data-materials-sync]')?.getAttribute('data-materials-sync') || null,
    };
  }, report.preseedMaterialId);
  report.checks.materialPane = matCheck;
  if (!matCheck.exists || !matCheck.text.includes("example.com")) failures.push(`材料面板未在列表项显示材料来源：${JSON.stringify(matCheck)}`);

  // 高保活与切换不重新初始化：DOM 节点引用保持
  await clickChipOrOpenPane("deck", "演示");
  await sleep(300);
  await js(() => { window.__r15DeckInner = document.querySelector('[data-deck-pane="true"]'); });
  await clickChipOrOpenPane("tasks", "任务与决策");
  await clickChipOrOpenPane("deck", "演示");
  const keepAliveOk = await js(() => ({
    deckInnerSame: window.__r15DeckInner && window.__r15DeckInner === document.querySelector('[data-deck-pane="true"]'),
    hostSame: window.__r15Refs.host === document.querySelector('aside[aria-label="工作台"]'),
    chatRootSame: window.__r15Refs.chatRoot === document.querySelector('aside[aria-label="工作台"]')?.previousElementSibling,
    stripSame: window.__r15Refs.strip === document.querySelector('[data-runtime-strip="true"]'),
  }));
  report.checks.keepAlive = keepAliveOk;
  if (!keepAliveOk.deckInnerSame || !keepAliveOk.hostSame || !keepAliveOk.stripSame) {
    failures.push(`Pane 切换导致重新挂载：${JSON.stringify(keepAliveOk)}`);
  }

  // ── Phase 2：已加载 Pane 本地切换 P95 ≤ 150ms，切 Pane 不重连 WS ──
  await runCommand("stats", { reset: true });
  await js(() => { window.__wsSentLog = []; });
  const switchTimes = await js(async () => {
    const tabs = ['deck', 'tasks', 'materials', 'reasoning'];
    const times = [];
    for (let i = 0; i < 24; i++) {
      const next = tabs[i % tabs.length];
      const btn = document.querySelector(`button[data-pane-chip="${next}"]`);
      if (!btn) return { error: 'missing chip ' + next };
      const t0 = performance.now();
      btn.click();
      while (true) {
        const activeChip = document.querySelector('[data-workbench-pane-switcher="true"]')?.getAttribute('data-pane-chip');
        const shell = document.querySelector(`[data-workbench-pane="${next}"]`);
        const shown = shell && getComputedStyle(shell).display !== 'none';
        if (activeChip === next && shown) break;
        await new Promise((r) => setTimeout(r, 2));
        if (performance.now() - t0 > 2000) return { error: 'switch timeout ' + next };
      }
      times.push(Number((performance.now() - t0).toFixed(2)));
    }
    return times;
  });
  if (!Array.isArray(switchTimes)) failures.push(`Pane 切换采样失败：${JSON.stringify(switchTimes)}`);
  const switchP95 = Array.isArray(switchTimes) ? p95(switchTimes) : null;
  report.metrics.paneSwitchP95Ms = switchP95;
  if (switchP95 !== null && switchP95 > 150) failures.push(`本地 Pane 切换 P95=${switchP95}ms 超出 150ms 目标`);

  const afterSwitch = await js(() => {
    const openMain = (window.__allWs || []).filter((w) => w !== window.__testPatchWs && (w.readyState === 0 || w.readyState === 1) && String(w.url).includes('/ws/chat/'));
    return { count: openMain.length };
  });
  const switchSentLog = await js(() => window.__wsSentLog || []);
  const switchStats = await runCommand("stats", { reset: true });
  const socketFramesDuringSwitch = switchSentLog.filter((item) => !item.isTest).map((item) => item.type);
  report.metrics.switchWs = { openCount: afterSwitch.count, sentTypes: socketFramesDuringSwitch };
  if (afterSwitch.count !== 1 || socketFramesDuringSwitch.length > 0) failures.push(`Pane 切换期间窗口发送了 WS 帧或重连：${JSON.stringify(report.metrics.switchWs)}`);

  // ── Phase 3：远端 patch 按 revision 合并、无重复回执、应用到面板 P95 ≤ 300ms ──
  await clickChipOrOpenPane("deck", "演示");
  await sleep(500);
  const patchResult = await js(async (args) => {
    const { sid, count } = args;
    const token = (await (await fetch('/api/auth/token')).json()).token;
    const wsUrl = location.origin.replace(/^http/, 'ws') + '/ws/chat/' + encodeURIComponent(sid);
    const ws = new WebSocket(wsUrl, [token]);
    ws.__isTestSender = true;
    window.__testPatchWs = ws;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('test patch ws open timeout')), 10_000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('test patch ws error')); }, { once: true });
    });

    const readRev = () => Number(document.querySelector('[data-deck-pane="true"]')?.getAttribute('data-deck-revision'));
    const getDoc = async () => {
      const r = await fetch('/api/docs/deck?session_id=' + encodeURIComponent(sid), { headers: { 'x-maxma-token': token } });
      return (await r.json()).document;
    };

    // 1) 同一 tick 连发 3 个递增 revision：缓冲层应合并为最高 revision 一次应用
    const doc0 = await getDoc();
    const burstTarget = doc0.revision + 3;
    for (let k = 1; k <= 3; k++) {
      const next = JSON.parse(JSON.stringify(doc0.payload));
      next.revision = doc0.revision + k;
      next.updatedAt = doc0.updatedAt + k * 20;
      next.title = `${doc0.payload.title.replace(/·R15#\d+$/, '')}·R15#${k}`;
      const prevUpdatedAt = doc0.updatedAt + (k - 1) * 20;
      ws.send(JSON.stringify({ type: 'deck_project_patch', payload: { request_id: crypto.randomUUID().replace(/-/g, ''), deck: next, revision: next.revision, base_updated_at: prevUpdatedAt } }));
    }
    const burstStart = performance.now();
    while (readRev() !== burstTarget) {
      await new Promise((r) => setTimeout(r, 5));
      if (performance.now() - burstStart > 5000) return { error: 'burst coalesce timeout, current rev=' + readRev() + ' target=' + burstTarget };
    }
    const burstAppliedMs = performance.now() - burstStart;

    // 2) 逐条 patch 计时 P95
    const singleTimes = [];
    for (let i = 0; i < count; i++) {
      const doc = await getDoc();
      const target = doc.revision + 1;
      const next = JSON.parse(JSON.stringify(doc.payload));
      next.revision = target;
      next.updatedAt = Math.max(Date.now(), doc.updatedAt + 10);
      const t0 = performance.now();
      ws.send(JSON.stringify({ type: 'deck_project_patch', payload: { request_id: crypto.randomUUID().replace(/-/g, ''), deck: next, revision: target, base_updated_at: doc.updatedAt } }));
      while (readRev() !== target) {
        await new Promise((r) => setTimeout(r, 2));
        if (performance.now() - t0 > 5000) return { error: 'single patch timeout ' + target + ' cur=' + readRev() };
      }
      singleTimes.push(Number((performance.now() - t0).toFixed(2)));
    }
    ws.close(1000);
    window.__testPatchWs = null;
    return { burstAppliedMs: Number(burstAppliedMs.toFixed(2)), burstTarget, singleTimes };
  }, { sid: sessionId, count: 8 }, 120_000);

  report.metrics.patchResult = patchResult;
  await sleep(800);
  const patchDocAfter = await api(`/api/docs/deck?session_id=${encodeURIComponent(sessionId)}`);
  const appPatchSends = await js(() => (window.__wsSentLog || []).filter((item) => !item.isTest && item.type === 'deck_project_patch').length);
  patchResult.appWindowSentLogAfterSwitch = await js(() => (window.__wsSentLog || []).filter((item) => !item.isTest).map((item) => item.type));
  const patchStats = await runCommand("stats", { reset: false });
  void patchStats;
  if (patchResult?.error) {
    failures.push(`远端 patch 应用失败：${patchResult.error}`);
  } else {
    const patchP95 = p95(patchResult.singleTimes);
    report.metrics.patchP95Ms = patchP95;
    if (patchP95 > 300) failures.push(`远端 patch 应用到面板 P95=${patchP95}ms 超出 300ms`);
    if (patchDocAfter.body.document?.revision !== patchResult.burstTarget + 8) {
      failures.push(`patch 后统一文档 revision 不符：期望 ${patchResult.burstTarget + 8}，实际 ${patchDocAfter.body.document?.revision}`);
    }
  }
  const windowPatchSends = appPatchSends;
  report.metrics.windowPatchSends = windowPatchSends;
  if (windowPatchSends !== 0) failures.push(`窗口收到远端 deck_project_patch 后重复发送了 ${windowPatchSends} 条 patch（重复回执/回声）`);

  // ── Phase 4：诊断抽屉覆盖式展示，不挤压工作台/聊天宽度 ──
  await clickChipOrOpenPane("deck", "演示");
  const beforeDrawer = await js(() => ({
    aside: document.querySelector('aside[aria-label="工作台"]').getBoundingClientRect().width,
    chat: document.querySelector('aside[aria-label="工作台"]').previousElementSibling.getBoundingClientRect().width,
  }));
  await js(() => document.querySelector('[data-runtime-diagnostics-open]').click());
  await waitJs(() => Boolean(document.querySelector('[data-runtime-diagnostics-drawer="true"]')), null, 10_000, "诊断抽屉打开");
  await sleep(1000);
  const drawerState = await js(() => {
    const aside = document.querySelector('aside[aria-label="工作台"]');
    const drawer = document.querySelector('[data-runtime-diagnostics-drawer="true"]').getBoundingClientRect();
    const asideRect = aside.getBoundingClientRect();
    return {
      widthUnchanged: Math.abs(asideRect.width - 0) > 0,
      asideWidth: asideRect.width,
      chatWidth: aside.previousElementSibling.getBoundingClientRect().width,
      drawerWithinAside: drawer.left >= asideRect.left - 1 && drawer.right <= asideRect.right + 1,
      runCount: document.querySelectorAll('[data-diagnostics-runs] [data-run-state]').length,
      syncBadges: document.querySelectorAll('[data-diagnostics-sync] [data-sync-surface]').length,
      metricsPresent: Boolean(document.querySelector('[data-diagnostics-metrics]')),
    };
  });
  report.checks.drawer = { ...drawerState, beforeDrawer };
  if (drawerState.asideWidth !== beforeDrawer.aside || drawerState.chatWidth !== beforeDrawer.chat || !drawerState.drawerWithinAside) {
    failures.push(`诊断抽屉改变了工作台/聊天区布局：${JSON.stringify({ beforeDrawer, drawerState })}`);
  }
  if (drawerState.runCount === 0 || drawerState.syncBadges !== 3 || !drawerState.metricsPresent) {
    failures.push(`诊断抽屉内容不完整：${JSON.stringify(drawerState)}`);
  }
  await js(() => document.querySelector('button[aria-label="关闭运行诊断"]').click());
  await sleep(200);

  // ── Phase 5：sessionTabs/宽度/顺序持久化在真实 reload 后不丢 ──
  await clickChipOrOpenPane("materials", "资料");
  await js(() => {
    const sep = document.querySelector('[role="separator"][aria-label="调整工作台宽度"]');
    sep.focus();
    sep.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  });
  await sleep(300);
  const beforeReload = await js((sid) => {
    const key = 'maxmahere.workbench-ui.v2';
    const stored = JSON.parse(localStorage.getItem(key) || '{}');
    return { width: stored.width, activeTab: stored.activeTab, sessionTab: stored.sessionTabs?.[sid], paneOrder: stored.paneOrder, version: stored.version };
  }, sessionId);
  report.checks.beforeReloadUi = beforeReload;
  await runCommand("reload");
  await openWorkbenchIfClosed();
  await waitJs(() => {
    const chip = document.querySelector('[data-workbench-pane-switcher="true"]');
    return chip?.getAttribute('data-pane-chip') === 'materials';
  }, null, 20_000, "reload 后恢复 sessionTabs=materials");
  const afterReloadUi = await js((sid) => {
    const key = 'maxmahere.workbench-ui.v2';
    const stored = JSON.parse(localStorage.getItem(key) || '{}');
    return { width: stored.width, activeTab: stored.activeTab, sessionTab: stored.sessionTabs?.[sid], paneOrder: stored.paneOrder };
  }, sessionId);
  report.checks.afterReloadUi = afterReloadUi;
  if (afterReloadUi.sessionTab !== "materials" || afterReloadUi.width !== beforeReload.width
      || JSON.stringify(afterReloadUi.paneOrder) !== JSON.stringify(beforeReload.paneOrder)) {
    failures.push(`reload 后 UI 状态丢失：before=${JSON.stringify(beforeReload)} after=${JSON.stringify(afterReloadUi)}`);
  }

  // ── Phase 6：WS 断线重连与 Runtime 状态恢复（重连后恢复 ≤ 2s） ──
  const recoveries = await js(async (sid) => {
    const results = [];
    for (let round = 0; round < 3; round++) {
      const mainWs = () => (window.__allWs || []).filter((w) => w !== window.__testPatchWs && String(w.url).includes('/ws/chat/' + sid) && w.readyState === 1).at(-1);
      const before = mainWs();
      if (!before) return { error: 'no open main ws before round ' + round };
      const tClose = performance.now();
      before.close(4000, 'r15-reconnect-test');
      let opened = null;
      let tOpen = 0;
      while (performance.now() - tClose < 20_000) {
        const next = (window.__allWs || []).filter((w) => w !== before && w !== window.__testPatchWs && String(w.url).includes('/ws/chat/' + sid) && w.readyState === 1).at(-1);
        if (next) { opened = next; tOpen = performance.now(); break; }
        await new Promise((r) => setTimeout(r, 20));
      }
      if (!opened) return { error: 'ws did not reopen in round ' + round };
      while (true) {
        const strip = document.querySelector('[data-runtime-status]');
        const label = strip?.getAttribute('data-runtime-status') || '';
        const seq = Number(strip?.getAttribute('data-runtime-event-seq') || 0);
        if ((label === '已就绪' || label === '运行中' || label === '等待确认') && seq > 0) break;
        await new Promise((r) => setTimeout(r, 20));
        if (performance.now() - tOpen > 15_000) return { error: 'runtime not recovered after reopen round ' + round };
      }
      results.push({
        reopenToRecoveredMs: Number((performance.now() - tOpen).toFixed(2)),
        closeToRecoveredMs: Number((performance.now() - tClose).toFixed(2)),
      });
      await new Promise((r) => setTimeout(r, 1200));
    }
    return results;
  }, sessionId, 90_000);
  report.metrics.wsRecovery = recoveries;
  if (recoveries?.error) failures.push(`WS 重连测试失败：${recoveries.error}`);
  else if (Array.isArray(recoveries)) {
    const reopenP95 = p95(recoveries.map((r) => r.reopenToRecoveredMs));
    report.metrics.wsRecoveryP95Ms = reopenP95;
    if (reopenP95 > 2000) failures.push(`WebSocket 重连后状态恢复 P95=${reopenP95}ms 超过 2000ms`);
  }

  // 清理后的主 WS 仍唯一
  const finalWs = await js(() => (window.__allWs || []).filter((w) => (w.readyState === 0 || w.readyState === 1) && String(w.url).includes('/ws/chat/')).length);
  report.metrics.finalOpenChatWs = finalWs;
  if (finalWs !== 1) failures.push(`重连多次后仍残留多个活跃 WS：${finalWs}`);

  const longTasks = await js(() => {
    try { window.__r15LongObserver?.disconnect(); } catch { /* */ }
    return window.__r15LongTasks || [];
  });
  report.metrics.longTasksDuringTurn = longTasks;

  const finalStats = await runCommand("stats", { reset: false });
  report.consoleErrors = finalStats.consoleErrors || [];
  if (report.consoleErrors.length) failures.push(`渲染进程出现 ${report.consoleErrors.length} 条 console error：${report.consoleErrors[0]}`);

  await runCommand("finish", {}, 15_000).catch(() => {});
  report.ok = failures.length === 0;
}

main().catch((error) => {
  report.failures.push(`脚本异常：${error?.stack || error}`);
  report.ok = false;
}).finally(async () => {
  try { if (driver && driver.exitCode === null) await runCommand("finish", {}, 5_000).catch(() => {}); } catch { /* */ }
  killTree(driver);
  killTree(backend);
  if (ctrlServer) ctrlServer.close();
  await sleep(500);
  if (!KEEP_TEMP) {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* */ }
    try { fs.rmSync(workspaceDir, { recursive: true, force: true }); } catch { /* */ }
  } else {
    console.log(`保留临时目录：${dataDir} ${workspaceDir}`);
  }
  if (!report.ok) {
    console.log("后端日志尾部：\n" + backendOut.slice(-2500));
    try {
      const snap = await runCommand("eval", { code: "JSON.stringify({href: location.href, ready: document.readyState, text: (document.body?.innerText || '').slice(0, 900), wsCount: (window.__allWs || []).length})" }, 8_000);
      console.log("页面诊断快照：", snap);
    } catch (e) { console.log("页面诊断失败：", String(e?.message || e)); }
    console.log("驱动 stdout 尾部：\n" + (globalThis.__driverOut || ""));
    console.log("驱动 stderr 尾部：\n" + (globalThis.__driverErr || ""));
  }
  console.log("WORKBENCH_R15_RESULT " + JSON.stringify(report, null, 2));
  console.log(report.ok ? "\nR15 真机工作台性能与运行态验收通过" : "\nR15 真机工作台性能与运行态验收未通过");
  process.exit(report.ok ? 0 : 1);
});
