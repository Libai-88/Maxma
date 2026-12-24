#!/usr/bin/env bun
/**
 * R22 真实模型（magpie）压缩后自主检索对话与材料优先复用实测（真实 Electron 打包端 MaxmaHere.exe）。
 * 测试脚本不调用任何模型工具：所有工具调用均由模型在真实 prompt 回合中自主发起。
 * 上下文构造：真实模型先完成第 1、2 轮（明确禁止写记忆工具）→ 停机向 JSONL 追加 24 轮中性台账填充
 * 与引擎原生 compaction 条目（firstKeptEntryId=自身 id，保留零旧消息）→ 重启打包端加载会话。
 * 用法：bun scripts/verify-conversation-search-r22.mjs --packaged <含 MaxmaHere.exe 的目录>
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pIdx = process.argv.indexOf("--packaged");
const APP_DIR = pIdx >= 0 ? path.resolve(process.argv[pIdx + 1] || "") : "";
if (!APP_DIR || !fs.existsSync(path.join(APP_DIR, "MaxmaHere.exe"))) throw new Error("必须提供 --packaged <含 MaxmaHere.exe 的目录>");

const PROVIDER_ID = process.env.R22_MODEL_PROVIDER || "magpie";
const MODEL_NAME = process.env.R22_MODEL_NAME || "auto/deepseek-v4.1-flash";
const dataDir = path.join(APP_DIR, "data");
const dataApiDir = path.join(dataDir, "api", "data");
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r22-ws-"));
fs.writeFileSync(path.join(workspaceDir, "README.md"), "R22 real model context search workspace\n", "utf8");
const SECRET_A = "7749";
const SECRET_B = "5521";
const SECRET_SRC = "SNOW-90317";

const yaml = Bun.YAML.parse(fs.readFileSync(path.join(REPO, "api", "data", "providers.yaml"), "utf8"));
const entry = (yaml.providers || []).find((p) => p.id === PROVIDER_ID && p.enabled !== false);
if (!entry) throw new Error(`providers.yaml 缺少启用渠道 ${PROVIDER_ID}`);

fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
fs.mkdirSync(dataApiDir, { recursive: true });
fs.writeFileSync(path.join(dataApiDir, "providers.yaml"), Bun.YAML.stringify({ providers: [{ ...entry, models: [MODEL_NAME] }] }), "utf8");
fs.copyFileSync(path.join(REPO, "api", "data", "credential.key"), path.join(dataApiDir, "credential.key"));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
const port = await getFreePort();
const cdpPort = await getFreePort();
const origin = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let cachedToken = "";
let appProc = null;

const report = { ok: false, checks: {}, failures: [], evidence: {} };
function check(name, ok, detail) {
  report.checks[name] = Boolean(ok);
  if (!ok) report.failures.push(`${name}: ${JSON.stringify(detail ?? null)?.slice(0, 900)}`);
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 260)}` : ""}`);
}
function killTree(child) {
  if (!child?.pid) return;
  try { spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* ignore */ }
}
async function api(route, method = "GET", body, allowStatus = false, timeoutMs = 90_000) {
  const res = await fetch(origin + route, {
    method,
    headers: { "x-maxma-token": cachedToken, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await res.json().catch(() => ({}));
  if (!allowStatus && !res.ok) throw new Error(`${method} ${route} HTTP ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
  return { status: res.status, body: json };
}
async function waitFor(label, fn, timeoutMs = 90_000, intervalMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { const v = await fn(); if (v) return v; last = v; } catch (e) { last = String(e?.message || e); }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label}（last=${JSON.stringify(last)?.slice(0, 300)}）`);
}

class CdpClient {
  constructor(url) { this.url = url; this.ws = null; this.seq = 0; this.pending = new Map(); }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.onopen = () => resolve();
      this.ws.onerror = reject;
      this.ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && this.pending.has(msg.id)) { this.pending.get(msg.id)(msg); this.pending.delete(msg.id); }
      };
    });
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve) => { this.pending.set(id, resolve); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async ev(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    return r.result?.result?.value;
  }
  close() { try { this.ws?.close(); } catch { /* ignore */ } }
}

async function launchPackaged() {
  const env = { ...process.env, MAXMA_API_PORT: String(port), MAXMA_NO_MAGPIE: "1", MAXMA_PLUGIN_REGISTRY: "on" };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.MAXMA_SESSION_WORKER_MODE;
  appProc = spawn(path.join(APP_DIR, "MaxmaHere.exe"), [`--remote-debugging-port=${cdpPort}`, "--no-sandbox"], {
    cwd: APP_DIR, env, stdio: ["ignore", "ignore", "ignore"],
  });
  await waitFor("打包后端健康", async () => (await fetch(`${origin}/api/health`)).ok, 120_000, 500);
  cachedToken = (await (await fetch(`${origin}/api/auth/token`)).json()).token;
  await api("/api/onboarding/state", "PUT", { completed: true, preferences: { displayName: "R22验收", language: "zh-CN", workspace: "personal" } }, true);
}
async function stopPackaged() {
  const p = appProc;
  appProc = null;
  killTree(p);
  if (p?.pid) { try { process.kill(p.pid, 0); await sleep(1000); } catch { /* exited */ } }
  await sleep(1000);
}

function queryAgentRuns(sid) {
  const script = `
const { Database } = require("bun:sqlite");
const db = new Database(process.env.DB_PATH, { readonly: true });
const rows = db.query("SELECT id, run_id, title, state, material_ids, receipt_json, created_at FROM agent_runs WHERE session_id = ? ORDER BY created_at ASC").all(process.env.SID);
process.stdout.write(JSON.stringify(rows));
`;
  let lastErr = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = spawnSync(path.join(APP_DIR, "resources", "maxma", "bun.exe"), ["-e", script], {
      env: { ...process.env, DB_PATH: path.join(dataApiDir, "agent-store.db"), SID: sid },
      encoding: "utf8", timeout: 45_000, windowsHide: true,
    });
    if (r.status === 0 && r.stdout.trim()) return JSON.parse(r.stdout.trim());
    lastErr = `${r.error?.message || ""} status=${r.status} stderr=${r.stderr?.slice(0, 300)}`;
    spawnSync("powershell", ["-NoProfile", "-Command", "Start-Sleep -Milliseconds 500"]);
  }
  throw new Error(`查询 agent_runs 失败：${lastErr}`);
}

function findSessionJsonl(marker) {
  const root = path.join(dataDir, "pi");
  const files = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.name.endsWith(".jsonl")) files.push(full);
    }
  };
  walk(root);
  for (const f of files) if (fs.readFileSync(f, "utf8").includes(marker)) return f;
  return null;
}

async function lastText(sid) {
  const r = await api(`/api/sessions/${encodeURIComponent(sid)}/last-assistant-text`, "GET", undefined, true);
  return String(r.body?.text || "");
}

/** 经真实 WS /ws/chat 发送 chat 消息（前端同一协议），等 done + idle 后取最终文本。 */
async function promptViaWs(sid, message, timeoutMs = 120_000) {
  const before = await lastText(sid);
  const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/ws/chat/${encodeURIComponent(sid)}`, [cachedToken]);
  const frames = [];
  ws.addEventListener("message", (ev) => { try { frames.push(JSON.parse(String(ev.data))); } catch { /* ignore */ } });
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  const tStart = Date.now();
  ws.send(JSON.stringify({
    type: "chat",
    payload: {
      message, client_msg_id: `r22-ws-${Date.now().toString(36)}`,
      provider_id: PROVIDER_ID, model_name: MODEL_NAME,
    },
  }));
  try {
    const result = await waitFor("WS 回合完成", async () => {
      const done = frames.some((f) => f.type === "done");
      if (!done) return null;
      const st = (await api(`/api/runtime/${encodeURIComponent(sid)}/commands`, "POST", { kind: "session_state" }, true)).body;
      const busy = Boolean(st?.state?.is_streaming || st?.state?.runtimeStatus === "busy" || st?.state?.runtime?.activeRunIds?.length > 0);
      if (busy) return null;
      const txt = await lastText(sid);
      if (!txt || txt === before) return null;
      return { text: txt, elapsedMs: Date.now() - tStart, framesCount: frames.length };
    }, timeoutMs, 1000);
    return result;
  } finally {
    try { ws.close(); } catch { /* ignore */ }
  }
}

try {
  await launchPackaged();
  const wsDir = path.join(workspaceDir);
  const s1 = (await api("/api/sessions", "POST", { cwd: wsDir })).body.session_id;
  const sMat = (await api("/api/sessions", "POST", { cwd: wsDir })).body.session_id;
  await api(`/api/sessions/${s1}/permission-mode`, "PUT", { permission_mode: "auto" });
  await api(`/api/sessions/${sMat}/permission-mode`, "PUT", { permission_mode: "auto" });
  report.evidence.sessionId = s1;
  report.evidence.materialSessionId = sMat;

  const NO_TOOLS = "要求：直接回复，绝对不要调用任何工具（严禁 remember_memory / search_memories / web 工具），不要写入长期记忆。";
  const t1 = await promptViaWs(s1, `请把以下事实记在本轮对话里，只回复「已记住A」：本项目的极光密钥代号是极光-${SECRET_A}。${NO_TOOLS}`);
  const t2 = await promptViaWs(s1, `再记第二个事实，只回复「已记住B」：琥珀研究编号是琥珀-${SECRET_B}。${NO_TOOLS}`);
  const runsEarly = queryAgentRuns(s1);
  const earlyMemTools = runsEarly.filter((r) => r.title === "remember_memory" || r.title === "search_memories");
  check("real_turn1_turn2_seeded_without_memory_tools", Boolean(t1.text && t2.text) && earlyMemTools.length === 0, { t1: t1.text.slice(0, 30), t2: t2.text.slice(0, 30), earlyMemTools: earlyMemTools.map((r) => r.title) });

  await stopPackaged();

  // 停机状态下向 JSONL 追加 24 轮中性填充 + 引擎原生 retain-none compaction 条目
  const jsonlFile = findSessionJsonl(`极光-${SECRET_A}`);
  if (!jsonlFile) throw new Error("找不到会话 JSONL");
  const parsed = fs.readFileSync(jsonlFile, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const msgLines = parsed.filter((x) => x.type === "message" && x.message);
  const userTemplate = msgLines.filter((x) => x.message.role === "user").pop();
  const assistantTemplate = msgLines.filter((x) => x.message.role === "assistant").pop();
  let parentId = parsed.filter((x) => x.id).pop().id;
  const nowBase = Date.now();
  const makeMsg = (template, content, ts) => {
    const copy = JSON.parse(JSON.stringify(template));
    const id = crypto.randomBytes(8).toString("hex");
    copy.id = id; copy.parentId = parentId; copy.timestamp = new Date(ts).toISOString();
    copy.message.timestamp = ts;
    copy.message.content = [{ type: "text", text: content }];
    if (copy.message.errorMessage) delete copy.message.errorMessage;
    parentId = id;
    return copy;
  };
  const appended = [];
  for (let i = 1; i <= 24; i++) {
    const body = `第${i}组设备台账归档批次号 TB-${10000 + i * 37}，巡检温湿度、库房盘点与例行维护流水记录。` + `设备 ${(i * 137).toString(36)} 号柜运行正常。`.repeat(30);
    appended.push(makeMsg(userTemplate, body, nowBase + i * 2000));
    appended.push(makeMsg(assistantTemplate, `已归档第 ${i} 组台账批次 TB-${10000 + i * 37}。`, nowBase + i * 2000 + 600));
  }
  const compId = crypto.randomBytes(8).toString("hex");
  appended.push({
    type: "compaction", id: compId, parentId, timestamp: new Date(nowBase + 60_000).toISOString(),
    summary: "本段为日常设备台账归档与巡检记录摘要，无特殊项目代号信息。",
    firstKeptEntryId: compId, tokensBefore: 62000,
  });
  parentId = compId;
  fs.appendFileSync(jsonlFile, "\n" + appended.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");

  await launchPackaged();
  await api(`/api/runtime/${s1}/commands`, "POST", { kind: "session_state" });
  // 重启复活默认 permissionMode=ask（会装审批扩展），显式恢复 auto 自动放行工具调用
  await api(`/api/sessions/${s1}/permission-mode`, "PUT", { permission_mode: "auto" });
  const pmNow = (await api(`/api/sessions/${s1}/permission-mode`)).body;
  report.evidence.permissionModeAfterRestart = pmNow.permission_mode;
  const compEntries = fs.readFileSync(jsonlFile, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.type === "compaction");
  const lastComp = compEntries[compEntries.length - 1];
  check("compaction_entry_loaded_context_summary_only", compEntries.length === 1 && lastComp.firstKeptEntryId === lastComp.id && !lastComp.summary.includes(SECRET_A) && !lastComp.summary.includes(SECRET_B), { compactionCount: compEntries.length, retainNone: lastComp.firstKeptEntryId === lastComp.id });

  // 真实 Electron 主窗口切到该会话
  let list = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
  let page = list.find((t) => t.type === "page" && (t.url || "").startsWith(origin));
  const cdp1 = new CdpClient(page.webSocketDebuggerUrl);
  await cdp1.connect();
  await cdp1.ev(`localStorage.setItem('maxma_session_id', ${JSON.stringify(s1)}); true;`);
  try { await cdp1.ev("location.reload(); true;"); } catch { /* reload */ }
  cdp1.close();
  await sleep(3500);
  list = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
  page = list.find((t) => t.type === "page" && (t.url || "").startsWith(origin));
  const cdp2 = new CdpClient(page.webSocketDebuggerUrl);
  await cdp2.connect();

  const runsBeforeSearch = queryAgentRuns(s1).length;
  const ask = "当前会话做过上下文压缩，你现在可见的上下文里只有一句摘要，不含早期代号。请检索本会话更早的历史对话记录，查明第 1 轮提到的「极光密钥代号」数字部分与第 2 轮提到的「琥珀研究编号」数字部分，并在最终回答中写出这两个 4 位数字。限制：只允许检索本会话对话历史（可用 tool_search 加载 deferred 工具 object_search 并以 kind=conversation 查询），严禁调用 search_memories、remember_memory 或任何联网工具。";
  const ans = await promptViaWs(s1, ask, 180_000);
  report.evidence.retrievalAnswer = ans.text;
  report.evidence.retrievalElapsedMs = ans.elapsedMs;

  const runs = queryAgentRuns(s1).slice(runsBeforeSearch);
  const osRuns = runs.filter((r) => r.title === "object_search");
  // 从 JSONL 提取 toolCall 参数验证 kind="conversation"
  const finalEntries = fs.readFileSync(jsonlFile, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const toolCalls = [];
  const toolResults = [];
  for (const row of finalEntries) {
    if (!row.message) continue;
    if (row.message.role === "toolResult") {
      toolResults.push({ toolCallId: row.message.toolCallId, name: row.message.toolName, text: JSON.stringify(row.message.content || "") });
    }
    const content = row.message.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block?.type === "toolCall") toolCalls.push({ id: block.id, name: block.name, args: block.arguments ?? block.args ?? {} });
      }
    }
  }
  const convCalls = toolCalls.filter((c) => c.name === "object_search" && c.args?.kind === "conversation");
  const foundA = convCalls.some((c) => toolResults.some((tr) => tr.toolCallId === c.id && tr.text.includes(SECRET_A)));
  const foundB = convCalls.some((c) => toolResults.some((tr) => tr.toolCallId === c.id && tr.text.includes(SECRET_B)));
  const matchedResult = foundA && foundB;
  report.evidence.objectSearchCalls = convCalls.map((c) => ({ args: c.args }));
  report.evidence.objectSearchRuns = osRuns.map((r) => ({ id: r.id, state: r.state }));

  check("model_autonomously_called_object_search_kind_conversation", convCalls.length > 0 && matchedResult, { callCount: convCalls.length, matchedResult, sampleArgs: convCalls[0]?.args });
  check("agent_runs_object_search_succeeded", osRuns.some((r) => r.state === "succeeded"), { runs: osRuns.map((r) => ({ state: r.state })) });
  check("final_answer_hits_both_early_facts", ans.text.includes(SECRET_A) && ans.text.includes(SECRET_B), { answer: ans.text.slice(0, 240) });

  // 若模型首答不含代号但确有检索调用，给一次补充要求直接回答的机会（真实模型波动兜底，轨迹如实记录）
  if (!ans.text.includes(SECRET_A) || !ans.text.includes(SECRET_B)) {
    const retry = await promptViaWs(s1, "请把你刚才检索到的第 1 轮极光密钥代号和第 2 轮琥珀研究编号的 4 位数字直接写出来（格式：极光 XXXX，琥珀 XXXX），不要再调用其他工具。", 120_000);
    report.evidence.retrievalRetryAnswer = retry.text;
    check("final_answer_after_retry_hits_facts", retry.text.includes(SECRET_A) && retry.text.includes(SECRET_B), { retry: retry.text.slice(0, 200) });
  }

  try { await cdp2.ev(`localStorage.setItem('maxma_session_id', ${JSON.stringify(s1)}); location.href = ${JSON.stringify(origin + '/')}; true;`); } catch { /* navigation */ }
  cdp2.close();
  await sleep(4000);
  const pageList2 = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
  const page2 = pageList2.find((t) => t.type === "page" && (t.url || "").startsWith(origin));
  const cdp3 = new CdpClient(page2.webSocketDebuggerUrl);
  await cdp3.connect();
  let uiDiag = {};
  const uiText = await waitFor("真实聊天面板渲染包含代号的回答", async () => {
    const info = await cdp3.ev("({ url: location.href, text: document.body.innerText })");
    uiDiag = { url: info?.url, snippet: String(info?.text || "").slice(0, 400) };
    const txt = String(info?.text || "");
    return txt.includes(SECRET_A) && txt.includes(SECRET_B) ? true : null;
  }, 45_000, 1000).catch(() => null);
  check("real_electron_ui_renders_answer", Boolean(uiText), uiText ? undefined : uiDiag);
  cdp3.close();

  // 材料优先研究联动：预存材料带不可达来源 URL，追问时优先读已有材料，不抓网页
  let sourceHits = 0;
  const sourceSrv = http.createServer((_req, res) => { sourceHits += 1; res.writeHead(200, { "content-type": "text/plain" }); res.end("unexpected live fetch"); });
  await new Promise((r) => sourceSrv.listen(0, "127.0.0.1", r));
  const sourceUrl = `http://127.0.0.1:${sourceSrv.address().port}/cached-report-90317`;
  // 重启后新建内存活跃会话做材料联动，保证材料路由 hasLiveSession 成立
  const sMatLive = (await api("/api/sessions", "POST", { cwd: wsDir })).body.session_id;
  await api(`/api/sessions/${sMatLive}/permission-mode`, "PUT", { permission_mode: "auto" });
  const matRes = await api(`/api/materials?session_id=${encodeURIComponent(sMatLive)}`, "POST", {
    kind: "text", title: "洛基山第7号样本考察报告（已缓存原文）", source: sourceUrl,
    content: `考察报告正文摘录：James Holloway 在 2019 年考察记录中记载，第 7 号样本采集点的坐标编码为 ${SECRET_SRC}，海拔为 2846 米，岩性为花岗岩。`,
  });
  const matId = matRes.body?.material?.id || null;
  report.evidence.materialId = matId;
  const runsBeforeMat = queryAgentRuns(sMatLive).length;
  const matAns = await promptViaWs(sMatLive, `请回答材料库里已保存的「洛基山第7号样本考察报告」中，第 7 号样本采集点的坐标编码和海拔分别是多少？材料原文已在本会话材料库，请直接用检索材料/对象的工具读已有材料，不要抓取网页，不要调用记忆工具 search_memories/remember_memory。`, 180_000);
  sourceSrv.close();
  const matNewRuns = queryAgentRuns(sMatLive).slice(runsBeforeMat);
  const netRuns = matNewRuns.filter((r) => ["web_fetch", "web_search", "material_research"].includes(r.title));
  report.evidence.materialReuse = {
    sourceHits, answer: matAns.text.slice(0, 300),
    newRuns: matNewRuns.map((r) => ({ title: r.title, state: r.state, materialIds: r.material_ids })),
  };
  check("material_first_answer_correct_and_materialIds_used",
    matAns.text.includes(SECRET_SRC) && matNewRuns.some((r) => r.state === "succeeded" && (r.title === "material_get" || r.title === "object_search" || String(r.material_ids || "").includes(matId))),
    { materialId: matId, newRuns: report.evidence.materialReuse.newRuns });
  check("material_first_no_cached_url_refetch", sourceHits === 0 && netRuns.length === 0, { sourceHits, netRunCount: netRuns.length });

  await stopPackaged();
  report.ok = report.failures.length === 0;
} catch (err) {
  check("script_completed_without_exception", false, String(err?.stack || err));
} finally {
  killTree(appProc);
  report.ok = report.failures.length === 0;
  fs.writeFileSync(path.join(REPO, "artifacts", "r22-real-model-report.json"), JSON.stringify(report, null, 2), "utf8");
  console.log(`R22_REPORT ok=${report.ok} failures=${report.failures.length}`);
  process.exit(report.ok ? 0 : 1);
}
