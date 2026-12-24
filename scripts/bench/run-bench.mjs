#!/usr/bin/env node
/**
 * scripts/bench/run-bench.mjs — R18 统一性能基准入口。
 *
 * 指标全部来自真实进程与真实 Electron 渲染进程；模型侧走本机 127.0.0.1 上的
 * OpenAI 兼容 stub（临时端口、SSE 流式），离线且不消耗外部 key/额度。
 * 指标定义与 A/B 用法见 scripts/bench/README.md。
 *
 *   node scripts/bench/run-bench.mjs [--out <file>] [--samples <n>]
 *        [--worker-mode inprocess|process] [--label <name>]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { requireBun } from "../_bun-bin.mjs";
import { HOST, sleep, round2, quantile, killTree, getFreePort, gitCommit, createHarness } from "./_bench-harness.mjs";

const BENCH_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(BENCH_DIR, "..", "..");
const PROVIDER_ID = "bench-stub";
const MODEL_NAME = "bench-stub-model";
const PANE_SWITCH_LIMIT_MS = 150;
const PATCH_APPLY_LIMIT_MS = 300;
const KEEP_TEMP = process.env.KEEP_TEMP === "1";
const USAGE = "node scripts/bench/run-bench.mjs [--out <file>] [--samples <n>] [--worker-mode inprocess|process] [--label <name>]";

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

const args = (() => {
  const argv = process.argv.slice(2);
  const parsed = { out: path.join(BENCH_DIR, "last-report.json"), samples: 5, workerMode: "inprocess", label: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = String(argv[i + 1] ?? "");
    if (flag === "--help" || flag === "-h") {
      console.log(USAGE);
      process.exit(0);
    }
    if (flag === "--out") parsed.out = path.resolve(value);
    else if (flag === "--samples") parsed.samples = Number(value);
    else if (flag === "--worker-mode") parsed.workerMode = value;
    else if (flag === "--label") parsed.label = value;
    else fail(`未知参数：${flag}`);
    i += 1;
  }
  if (!["inprocess", "process"].includes(parsed.workerMode)) fail(`--worker-mode 只接受 inprocess|process，收到 ${parsed.workerMode}`);
  if (!Number.isInteger(parsed.samples) || parsed.samples < 1 || parsed.samples > 20) fail("--samples 必须是 1-20 的整数");
  return parsed;
})();

const samples = args.samples;
const workerMode = args.workerMode;
const BUN = requireBun({ root: REPO, what: "run-bench.mjs" });
const harness = createHarness({ repo: REPO, bun: BUN, workerMode, providerId: PROVIDER_ID, modelName: MODEL_NAME });
const stub = harness.stub;

const tempDirs = [];
const failures = [];
const evidence = {};
let mainBackend = null;
let mainBackendPort = 0;
let origin = "";
let token = "";
let driver = null;
let driverOut = "";
let channel = null;

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function api(route, method = "GET", body) {
  const res = await fetch(origin + route, {
    method,
    headers: { "x-maxma-token": token, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(45_000),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function apiOk(route, method = "GET", body) {
  const res = await api(route, method, body);
  if (res.status >= 300) throw new Error(`${method} ${route} → HTTP ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);
  return res.body;
}

/** 每次冷启动都用全新临时数据目录，量 spawn → /api/health 200 的墙钟时间。 */
async function measureColdStarts() {
  const times = [];
  for (let i = 0; i < samples; i += 1) {
    const dataDir = makeTempDir("maxma-bench-cold-");
    harness.seedDataDir(dataDir);
    const port = await getFreePort();
    const child = harness.spawnBackend(dataDir, port);
    const startedAt = performance.now();
    try {
      await harness.waitHealthy(`http://${HOST}:${port}`, child);
      times.push(round2(performance.now() - startedAt));
    } finally {
      killTree(child);
      await sleep(400);
    }
  }
  evidence.coldStartsMs = times;
  return times;
}

/** (10 个活跃会话后的后端进程树 RSS − 0 会话时的 RSS) / 10。 */
async function measureIdleRss(workDir) {
  const before = harness.treeRssMb(mainBackend.pid);
  const sessionIds = [];
  for (let i = 0; i < 10; i += 1) {
    const created = await apiOk("/api/sessions", "POST", { cwd: workDir });
    sessionIds.push(created.session_id);
    await apiOk(`/api/sessions/${encodeURIComponent(created.session_id)}`);
  }
  await sleep(2000);
  const after = harness.treeRssMb(mainBackend.pid);
  evidence.idleRss = {
    beforeMb: round2(before.mb), afterMb: round2(after.mb),
    processesBefore: before.processes, processesAfter: after.processes, sessions: sessionIds.length,
  };
  return { value: round2((after.mb - before.mb) / sessionIds.length), sessionIds };
}

/** 直连 /ws/chat 发 chat 帧 → 首个 token 事件（不经 UI 的后端 + worker 往返）。 */
async function measurePromptRpc(sessionId) {
  const ws = new WebSocket(`ws://${HOST}:${mainBackendPort}/ws/chat/${encodeURIComponent(sessionId)}`, [token]);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("直连 /ws/chat 打开超时")), 20_000);
    ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener("error", (event) => {
      clearTimeout(timer);
      reject(new Error(`直连 /ws/chat 失败：${event?.message || event?.type || "error"}`));
    }, { once: true });
  });
  let frames = [];
  ws.addEventListener("message", (event) => {
    let frame = {};
    try { frame = JSON.parse(String(event.data)); } catch { /* 非 JSON 帧忽略 */ }
    frames.push({ type: String(frame.type || ""), at: performance.now(), payload: frame.payload });
  });
  const sendRound = async (tag) => {
    frames = [];
    const sentAt = performance.now();
    ws.send(JSON.stringify({
      type: "chat",
      payload: {
        message: `基准回合 ${tag}：只输出纯文本。`,
        provider_id: PROVIDER_ID, model_name: MODEL_NAME,
        client_msg_id: `bench-rpc-${tag}-${Date.now()}`,
      },
    }));
    let ack = null;
    while (performance.now() - sentAt < 60_000) {
      const errorFrame = frames.find((frame) => frame.type === "error");
      if (errorFrame) throw new Error(`prompt 回合返回 error：${JSON.stringify(errorFrame.payload).slice(0, 400)}`);
      const tokenFrame = frames.find((frame) => frame.type === "token");
      if (tokenFrame) { ack = tokenFrame.at - sentAt; break; }
      await sleep(2);
    }
    if (ack === null) throw new Error(`prompt 回合 ${tag} 在 60s 内没有收到首个 token 事件`);
    const doneDeadline = Date.now() + 60_000;
    while (Date.now() < doneDeadline && !frames.some((frame) => frame.type === "done")) await sleep(10);
    if (!frames.some((frame) => frame.type === "done")) throw new Error(`prompt 回合 ${tag} 没有 done 事件`);
    await sleep(120);
    return round2(ack);
  };
  const ackTimes = [];
  try {
    await sendRound("warmup");
    for (let i = 0; i < samples; i += 1) ackTimes.push(await sendRound(String(i)));
  } finally {
    try { ws.close(); } catch { /* 已断开 */ }
  }
  evidence.promptRpcAckMs = ackTimes;
  return quantile(ackTimes, 0.95);
}

async function openPane(tab, label) {
  await channel.jsEval((t) => {
    const chip = document.querySelector(`button[data-pane-chip="${t}"]`);
    if (chip) {
      if (chip.getAttribute("aria-selected") !== "true") chip.click();
      return true;
    }
    document.querySelector('button[aria-label="添加工作台面板"]')?.click();
    return true;
  }, tab);
  const ready = (t) => Boolean(document.querySelector(`button[data-pane-chip="${t}"]`));
  if (!(await channel.jsEval(ready, tab))) {
    await sleep(250);
    await channel.jsEval((lbl) => {
      const item = document.querySelector(`button[aria-label="打开面板：${lbl}"]`)
        || [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").endsWith(`：${lbl}`));
      if (item) item.click();
    }, label);
  }
  await channel.waitJs(ready, tab, 20_000, `面板 ${tab} 就绪`);
}

async function measureElectron(sessionId, workDir) {
  const electronExe = path.join(REPO, "desktop", "node_modules", "electron", "dist",
    process.platform === "win32" ? "electron.exe" : "electron");
  if (!fs.existsSync(electronExe)) throw new Error(`找不到 Electron 可执行文件：${electronExe}`);

  channel = harness.createChannel();
  const ctrlUrl = await channel.start();
  driver = spawn(electronExe, [path.join(BENCH_DIR, "_electron-driver.cjs")], {
    cwd: REPO,
    env: {
      ...harness.backendEnv(workDir, mainBackendPort),
      DRIVE_BASE: origin, DRIVE_SESSION_ID: sessionId,
      DRIVE_PROVIDER: PROVIDER_ID, DRIVE_MODEL: MODEL_NAME,
      DRIVE_DATA_DIR: workDir, DRIVE_CTRL_URL: ctrlUrl, DRIVE_CTRL_KEY: channel.key,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const collect = (chunk) => { driverOut = (driverOut + String(chunk)).slice(-20_000); };
  driver.stdout.on("data", collect);
  driver.stderr.on("data", collect);

  // patch 应用延迟需要一个已存在的 deck 文档（deck 文档必须带 version=1 才会被接受）
  await apiOk(`/api/docs/deck?session_id=${encodeURIComponent(sessionId)}`, "PUT", {
    payload: { id: "bench-deck", version: 1, title: "R18 基准演示", slides: [{ id: "s1", title: "基准页" }] },
    baseRevision: null,
  });

  await channel.waitJs(() => Boolean(document.querySelector('[data-slot="composer"] textarea')), null, 60_000, "聊天输入框就绪");
  await channel.jsEval(() => {
    const aside = document.querySelector('aside[aria-label="工作台"]');
    const closed = aside && (aside.inert || aside.style.width === "0px" || aside.getBoundingClientRect().width < 10);
    if (closed) document.querySelector('button[aria-label="工作台"]')?.click();
    return true;
  });
  await channel.waitJs(() => {
    const aside = document.querySelector('aside[aria-label="工作台"]');
    return Boolean(aside && !aside.inert && aside.getBoundingClientRect().width > 50);
  }, null, 30_000, "工作台打开");
  for (const [tab, label] of [["deck", "演示"], ["tasks", "任务与决策"], ["materials", "材料"], ["reasoning", "推理"]]) {
    await openPane(tab, label);
  }
  await sleep(1500);

  const paneSwitch = await channel.runCommand("pane_switch", { rounds: 24 }, 120_000);
  if (paneSwitch?.error) throw new Error(`Pane 切换采样失败：${paneSwitch.error}`);
  evidence.paneSwitchTimesMs = paneSwitch.times;

  await openPane("deck", "演示");
  await sleep(400);
  const patchApply = await channel.runCommand("patch_apply", { sid: sessionId, count: Math.max(5, samples) }, 150_000);
  if (patchApply?.error) throw new Error(`远端 patch 测量失败：${patchApply.error}`);
  evidence.patchApplyTimesMs = patchApply.times;

  await channel.runCommand("stream_arm", {}, 30_000);
  stub.tokens = 200;
  stub.gapMs = 8;
  await channel.runCommand("stream_begin", {}, 30_000);
  await channel.runCommand("send_prompt", { text: "基准流式回合：请只输出纯文本，不要调用任何工具。" }, 90_000);
  const streamWindow = await channel.runCommand("stream_wait", { timeoutMs: 120_000 }, 150_000);
  const streamStats = await channel.runCommand("stream_collect", {}, 30_000);
  evidence.stream = {
    windowMs: streamWindow.windowMs, sawStreamingButton: streamWindow.sawStreaming,
    frameSamples: streamStats.frameGaps.length, longTasks: streamStats.longTasks,
  };
  if (streamStats.frameGaps.length < 10) {
    throw new Error(`流式期间只采到 ${streamStats.frameGaps.length} 个渲染帧，无法给出可信的帧间隔 P95`);
  }
  evidence.consoleErrors = (await channel.runCommand("stats", {}, 15_000)).consoleErrors || [];
  await channel.runCommand("finish", {}, 20_000).catch(() => {});
  return {
    paneSwitchP95Ms: round2(quantile(paneSwitch.times, 0.95)),
    remotePatchApplyP95Ms: round2(quantile(patchApply.times, 0.95)),
    streamLongTasksOver50Ms: streamStats.longTasks.length,
    streamFrameGapP95Ms: round2(quantile(streamStats.frameGaps, 0.95)),
  };
}

async function main() {
  console.log(`[bench] bun=${BUN} samples=${samples} workerMode=${workerMode} label=${args.label || "-"}`);
  await harness.startModelStub();
  const coldStarts = await measureColdStarts();

  const dataDir = makeTempDir("maxma-bench-data-");
  const workDir = makeTempDir("maxma-bench-ws-");
  fs.writeFileSync(path.join(workDir, "README.md"), "R18 benchmark workspace\n", "utf8");
  const git = (...gitArgs) => execFileSync("git", gitArgs, { cwd: workDir, encoding: "utf8", stdio: "pipe" });
  git("init", "-b", "main");
  git("config", "user.name", "Maxma Bench");
  git("config", "user.email", "bench@maxma.local");
  git("add", "-A");
  git("commit", "-m", "initial");

  harness.seedDataDir(dataDir);
  mainBackendPort = await getFreePort();
  origin = `http://${HOST}:${mainBackendPort}`;
  mainBackend = harness.spawnBackend(dataDir, mainBackendPort);
  await harness.waitHealthy(origin, mainBackend);
  token = (await (await fetch(`${origin}/api/auth/token`)).json()).token;
  await apiOk("/api/onboarding/state", "PUT", {
    completed: true, preferences: { displayName: "R18 Bench", language: "zh-CN", workspace: "personal" },
  });

  const rss = await measureIdleRss(workDir);
  stub.tokens = 4;
  stub.gapMs = 1;
  const promptRpcAckMsP95 = await measurePromptRpc(rss.sessionIds[1]);
  const electron = await measureElectron(rss.sessionIds[0], workDir);

  const metrics = {
    backendHealthMs: { p50: round2(quantile(coldStarts, 0.5)), p95: round2(quantile(coldStarts, 0.95)) },
    paneSwitchP95Ms: electron.paneSwitchP95Ms,
    remotePatchApplyP95Ms: electron.remotePatchApplyP95Ms,
    streamLongTasksOver50Ms: electron.streamLongTasksOver50Ms,
    streamFrameGapP95Ms: electron.streamFrameGapP95Ms,
    idleRssMbPerActiveSession: rss.value,
    promptRpcAckMsP95,
  };
  const report = {
    schemaVersion: 1,
    commit: gitCommit(REPO),
    machine: {
      platform: `${process.platform} ${os.release()} ${os.arch()}`,
      cpu: (os.cpus()[0]?.model || "unknown").trim(),
      memoryGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    },
    samples,
    label: args.label,
    workerMode,
    metrics,
  };

  for (const [name, value] of Object.entries(metrics)) {
    for (const [key, leaf] of Object.entries(value && typeof value === "object" ? value : { value })) {
      if (typeof leaf !== "number" || !Number.isFinite(leaf)) failures.push(`指标 ${name}.${key} 未取到有效数值：${JSON.stringify(leaf)}`);
    }
  }
  if (metrics.paneSwitchP95Ms > PANE_SWITCH_LIMIT_MS) {
    failures.push(`Pane 切换 P95=${metrics.paneSwitchP95Ms}ms 超过阈值 ${PANE_SWITCH_LIMIT_MS}ms`);
  }
  if (metrics.remotePatchApplyP95Ms > PATCH_APPLY_LIMIT_MS) {
    failures.push(`远端 patch 应用 P95=${metrics.remotePatchApplyP95Ms}ms 超过阈值 ${PATCH_APPLY_LIMIT_MS}ms`);
  }

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`[bench] 报告已写入 ${path.relative(REPO, args.out)}`);
  console.log(JSON.stringify(report, null, 2));
  console.log(`[bench] 明细：冷启动 ${coldStarts.join(",")}ms；prompt ack ${evidence.promptRpcAckMs.join(",")}ms；`
    + `帧样本 ${evidence.stream.frameSamples}（窗口 ${evidence.stream.windowMs}ms）；`
    + `RSS ${evidence.idleRss.beforeMb}→${evidence.idleRss.afterMb}MB（${evidence.idleRss.processesBefore}→${evidence.idleRss.processesAfter} 进程）`);
  if (failures.length) {
    for (const item of failures) console.error(`✗ ${item}`);
    process.exitCode = 1;
  } else {
    console.log("[bench] 全部指标在阈值内");
  }
}

main().catch((error) => {
  failures.push(`基准执行失败：${error?.stack || error}`);
  console.error(`✗ 基准执行失败：${error?.stack || error}`);
  process.exitCode = 1;
}).finally(async () => {
  try { if (driver && driver.exitCode === null) await channel.runCommand("finish", {}, 5_000).catch(() => {}); } catch { /* 已退出 */ }
  killTree(driver);
  killTree(mainBackend);
  if (failures.length && driverOut) console.error("[bench] driver 输出尾部：\n" + driverOut.slice(-2000));
  const log = harness.backendLog;
  if (failures.length && log.length) console.error("[bench] 后端日志尾部：\n" + log.slice(-4).join("").slice(-2000));
  try { channel?.close(); } catch { /* 已关闭 */ }
  harness.closeModelStub();
  await sleep(500);
  if (KEEP_TEMP) console.log(`[bench] 保留临时目录：${tempDirs.join(" ")}`);
  else for (const dir of tempDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 句柄释放延迟 */ }
  }
  process.exit(process.exitCode || 0);
});
