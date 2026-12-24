#!/usr/bin/env bun
/**
 * R14 真实模型端到端验收：模型在真实 Electron 工作台从 UI 输入发起工具调用，脚本不直接调用任何业务工具。
 * 覆盖：能力发现（capability_list/capability_get）、材料优先与对象检索（object_search）、
 * 抛出异常归一化为 failureKind、失败 run 落库（agent_runs.state=failed）及 run_status 查询回执。
 * 运行：bun scripts/verify-model-capability-flow.mjs [--model auto/deepseek-v4.1-flash]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Database } from "bun:sqlite";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argValue = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
};
const PROVIDER_ID = argValue("--provider", process.env.R14_PROVIDER || "magpie");
const MODEL_NAME = argValue("--model", process.env.R14_MODEL || "auto/deepseek-v4.1-flash");
const BACKEND_PORT = Number(process.env.BACKEND_PORT || 8197);
const ORIGIN = `http://127.0.0.1:${BACKEND_PORT}`;
const TURN_TIMEOUT_MS = Number(process.env.MODEL_TURN_TIMEOUT_MS || 540_000);
const KEEP_TEMP = process.env.KEEP_TEMP === "1";
const MISSING_ID = "mat_r14_missing_0001";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r14-model-data-"));
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r14-model-ws-"));
fs.writeFileSync(path.join(workspaceDir, "README.md"), "R14 model capability flow workspace\n", "utf8");
const git = (...args) => execFileSync("git", args, { cwd: workspaceDir, encoding: "utf8", stdio: "pipe" });
git("init", "-b", "main");
git("config", "user.name", "Maxma Model Test");
git("config", "user.email", "model-test@maxma.local");
git("add", "-A");
git("commit", "-m", "initial");

function seedProvider() {
  const sourceDir = path.join(REPO, "api", "data");
  const targetDir = path.join(dataDir, "api", "data");
  fs.mkdirSync(targetDir, { recursive: true });
  const yaml = Bun.YAML.parse(fs.readFileSync(path.join(sourceDir, "providers.yaml"), "utf8"));
  const entry = (yaml?.providers || []).find((item) => item.id === PROVIDER_ID && item.enabled !== false);
  if (!entry) throw new Error(`源 providers.yaml 缺少启用的渠道 ${PROVIDER_ID}`);
  fs.copyFileSync(path.join(sourceDir, "credential.key"), path.join(targetDir, "credential.key"));
  fs.writeFileSync(path.join(targetDir, "providers.yaml"), Bun.YAML.stringify({ providers: [{ ...entry, models: [MODEL_NAME] }] }), "utf8");
}
seedProvider();

let backendOut = "";
let backend = null;
let driver = null;
let ctrlServer = null;
let ws = null;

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

function cleanBackendLog(text) {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/g, "Bearer ***")
    .replace(/encv1:[A-Za-z0-9._-]+/g, "encv1:***")
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-***");
}

async function api(route, method = "GET", body) {
  const token = (await (await fetch(`${ORIGIN}/api/auth/token`)).json()).token;
  const response = await fetch(ORIGIN + route, {
    method,
    headers: { "x-maxma-token": token, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

function parseJsonText(value) {
  if (value && typeof value === "object") return value;
  if (typeof value !== "string" || !value.trim()) return null;
  try { return JSON.parse(value); } catch { return null; }
}

let currentTurn = null;
let cachedToken = "";
function openObserver(sessionId) {
  return new Promise((resolve, reject) => {
    const wsUrl = ORIGIN.replace(/^http/, "ws") + `/ws/chat/${encodeURIComponent(sessionId)}`;
    ws = new WebSocket(wsUrl, cachedToken);
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; reject(new Error("observer WS hello timeout")); } }, 15_000);
    ws.addEventListener("error", () => { if (!settled) { settled = true; clearTimeout(timer); reject(new Error("observer WS error")); } });
    ws.addEventListener("message", ({ data }) => {
      let frame;
      try { frame = JSON.parse(String(data)); } catch { return; }
      if (frame.type === "hello" && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve();
        return;
      }
      const turn = currentTurn;
      if (!turn || turn.done || Date.now() - turn.startedAt > TURN_TIMEOUT_MS + 10_000) return;
      const p = frame.payload || {};
      if (frame.type === "tool_start") {
        const id = String(p.tool_call_id || `${p.tool_name}-${turn.tools.length}`);
        const rec = { toolCallId: id, runId: p.run_id ?? null, name: String(p.tool_name || ""), input: parseJsonText(p.input) ?? String(p.input ?? "").slice(0, 1200), at: Date.now(), end: null };
        turn.byId.set(id, rec);
        turn.tools.push(rec);
      } else if (frame.type === "tool_end") {
        const id = p.tool_call_id ? String(p.tool_call_id) : null;
        const rec = (id && turn.byId.get(id)) || [...turn.tools].reverse().find((item) => item.name === p.tool_name && !item.end);
        if (rec) {
          rec.end = Date.now();
          rec.elapsedMs = rec.end - rec.at;
          const rawOut = String(p.output ?? "");
          const outer = parseJsonText(rawOut);
          const innerText = outer && Array.isArray(outer.content)
            ? outer.content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("\n")
            : rawOut;
          rec.innerOutput = innerText;
          rec.parsed = parseJsonText(innerText);
          rec.toolData = p.tool_data ?? outer?.details ?? null;
        }
      } else if (frame.type === "tool_error") {
        turn.toolErrors.push({ name: String(p.tool_name || ""), error: String(p.error || "").slice(0, 500) });
      } else if (frame.type === "answer") {
        turn.answers.push(String(p.content || ""));
      } else if (frame.type === "token") {
        turn.tokenCount += 1;
      } else if (frame.type === "error") {
        if (p.code !== "BUSY") {
          turn.errors.push({ code: String(p.code || ""), message: String(p.message || "").slice(0, 400) });
          if (turn.fatalResolve) {
            const r = turn.fatalResolve;
            turn.fatalResolve = null;
            setTimeout(r, 1_500);
          }
        }
      } else if (frame.type === "done") {
        turn.done = true;
        turn.donePayload = p;
        if (turn.fatalResolve) { const r = turn.fatalResolve; turn.fatalResolve = null; r(); }
      }
    });
  });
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
        req.on("data", (chunk) => { raw += chunk; });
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

function runCommand(action, extra = {}, timeoutMs = 120_000) {
  const seq = nextSeq++;
  commandQueue.push({ seq, action, ...extra });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingResults.delete(seq);
      reject(new Error(`driver command ${action} timed out`));
    }, timeoutMs);
    pendingResults.set(seq, (body) => {
      clearTimeout(timer);
      if (!body.ok) reject(new Error(`driver ${action} failed: ${body.error}`));
      else resolve(body.data);
    });
  });
}

async function runModelTurn(index, prompt) {
  currentTurn = {
    index, startedAt: Date.now(), tools: [], byId: new Map(),
    toolErrors: [], answers: [], tokenCount: 0, errors: [],
    done: false, fatalResolve: null,
  };
  const donePromise = new Promise((resolve) => { currentTurn.fatalResolve = resolve; });
  console.log(`[r14-flow] turn ${index} sending prompt...`);
  await runCommand("send_prompt", { text: prompt }, 120_000);
  const progressTimer = setInterval(() => {
    const t = currentTurn;
    if (t && !t.done) console.log(`[r14-flow] turn ${index} running ${(Date.now() - t.startedAt) / 1000 | 0}s tools=[${t.tools.map((x) => x.name).join(",")}]`);
  }, 20_000);
  await Promise.race([
    donePromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Turn ${index} timed out after ${TURN_TIMEOUT_MS}ms; tools: ${currentTurn.tools.map((t) => t.name).join(",")}; errors: ${JSON.stringify(currentTurn.errors)}`)), TURN_TIMEOUT_MS)),
  ]);
  clearInterval(progressTimer);
  console.log(`[r14-flow] turn ${index} finished done=${currentTurn.done} tools=${currentTurn.tools.map((t) => t.name).join(",")}`);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const snapshot = {
    index, done: currentTurn.done, durationMs: Date.now() - currentTurn.startedAt,
    toolNames: currentTurn.tools.map((t) => t.name),
    tokenCount: currentTurn.tokenCount,
    finalAnswer: currentTurn.answers.at(-1) || "",
    tools: currentTurn.tools.map(({ name, input, innerOutput, parsed, toolData, elapsedMs, toolCallId }) => ({ name, input, output: (innerOutput || "").slice(0, 10_000), parsed, toolData, elapsedMs, toolCallId })),
    toolErrors: currentTurn.toolErrors,
    errors: currentTurn.errors,
  };
  currentTurn = null;
  return snapshot;
}

const report = { ok: false, model: MODEL_NAME, sessionId: "", failures: [], http: {}, turns: [], runsDb: [], docSummary: null, consoleErrors: [] };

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
  backend.stdout.on("data", (c) => { backendOut = (backendOut + String(c)).slice(-200_000); });
  backend.stderr.on("data", (c) => { backendOut = (backendOut + String(c)).slice(-200_000); });

  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`${ORIGIN}/api/health`)).ok) break; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  cachedToken = (await (await fetch(`${ORIGIN}/api/auth/token`)).json()).token;
  await api("/api/onboarding/state", "PUT", { completed: true, preferences: { displayName: "R14验收", language: "zh-CN", workspace: "personal" } });

  const providers = (await api("/api/providers")).body;
  const providerList = Array.isArray(providers) ? providers : providers.providers || [];
  if (!providerList.some((item) => item.id === PROVIDER_ID)) throw new Error(`隔离后端没有渠道 ${PROVIDER_ID}`);

  const created = await api("/api/sessions", "POST", { cwd: workspaceDir });
  const sessionId = created.body.session_id;
  if (!sessionId) throw new Error(`create session failed: ${JSON.stringify(created.body)}`);
  report.sessionId = sessionId;
  const perm = await api(`/api/sessions/${encodeURIComponent(sessionId)}/permission-mode`, "PUT", { permission_mode: "auto" });
  if (perm.status !== 200) throw new Error(`set permission-mode failed: ${JSON.stringify(perm.body)}`);

  // REST 单源接口先独立核验（不触发模型）
  const reg = await api(`/api/capabilities/registry?query=deck`);
  const regBody = reg.body;
  report.http.registry = { status: reg.status, count: regBody.count, hasDeck: (regBody.capabilities || []).some((c) => c.id === "deck"), hasBrowserRequiresDesktop: (await api("/api/capabilities/registry?query=browser")).body.capabilities?.some((c) => c.id === "browser" && c.availability === "requires_desktop") };
  const capDoc = await api("/api/capability-docs/deck");
  report.http.capabilityDoc = { status: capDoc.status, hasMarkdown: typeof capDoc.body.markdown === "string" && capDoc.body.markdown.length > 200, mentionsProtocol: String(capDoc.body.markdown || "").includes("maxma-runtime") };
  if (report.http.registry.status !== 200 || !report.http.registry.hasDeck) report.failures.push("REST /api/capabilities/registry 未返回统一 deck 能力");
  if (report.http.capabilityDoc.status !== 200 || !report.http.capabilityDoc.hasMarkdown) report.failures.push("REST /api/capability-docs/deck 未返回技能 markdown");

  await openObserver(sessionId);
  const ctrlUrl = await startControlServer();
  driver = spawn(path.join(REPO, "desktop", "node_modules", "electron", "dist", "electron.exe"), [path.join(REPO, "scripts", "_model-material-flow-driver.cjs")], {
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
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  driver.stderr.on("data", () => {});
  driver.stdout.on("data", () => {});

  const prompt1 = [
    "请帮我在工作台「演示」面板做一份简短的 2 页演示草稿：《远程团队异步协作的两个核心原则》。要求：",
    "1）动手前先查清楚当前环境里演示（deck）能力的可用性、权限要求和能力协议要点（工作台有专门查询能力列表/详情的工具，先用 tool_search 按需加载再查，不要凭记忆猜）；",
    "2）先查本会话材料库有没有相关资料，再用对象检索工具查一下当前会话已有的文档对象记录；如果材料库为空，可以基于清晰的协作原则写要点，不必强行联网；",
    "3）需求已明确，不要再用 ask_user 问我。大纲确认卡出现时正常发起，由用户点击确认。",
    "完成后不用导出 PPTX，也不用 visual 渲染检查，两三句话告诉我你查了哪些能力信息、演示文档当前 revision 是多少。",
  ].join("");

  const turn1 = await runModelTurn(1, prompt1);
  report.turns.push(turn1);

  const deckRes = await api(`/api/docs/deck?session_id=${encodeURIComponent(sessionId)}`);
  const deckDoc = deckRes.body.document || null;
  report.docSummary = (await api(`/api/docs?session_id=${encodeURIComponent(sessionId)}`)).body;
  const ui1 = await runCommand("collect", {}, 30_000);
  report.deck = { httpStatus: deckRes.status, revision: deckDoc?.revision ?? null, title: deckDoc?.payload?.title ?? null, slideCount: Array.isArray(deckDoc?.payload?.slides) ? deckDoc.payload.slides.length : 0, ui: { deckPaneVisible: ui1.deckPaneVisible, artifactIdentifiers: ui1.artifactIdentifiers } };
  report.consoleErrors = ui1.consoleErrors || [];

  const prompt2 = [
    `接下来帮我排查一个小问题：我手头的材料 id「${MISSING_ID}」好像失效了，请用 material_get 试着读一下它确认（material_get 若未加载可先用 tool_search 加载）。`,
    "如果读取失败，请看清回执里的 failureKind、retryable、hint，严格按 hint 处理，不要拿同一个无效 id 反复重试。",
    "然后用 run_status 查一下当前会话最近的工具运行记录里有没有这次失败，最后简短告诉我：",
    "1）这次 material_get 失败的 failureKind 是什么、能不能直接盲目重试；",
    "2）run_status 返回的这条失败 run 记录的 state 是什么。",
  ].join("");

  const turn2 = await runModelTurn(2, prompt2);
  report.turns.push(turn2);
  const ui2 = await runCommand("collect", {}, 30_000);
  report.consoleErrors = [...report.consoleErrors, ...(ui2.consoleErrors || [])];

  // 直接读隔离 SQLite 核验 agent_runs 持久化回执（非业务工具调用）
  const sqlite = new Database(path.join(dataDir, "agent-store.db"), { readonly: true });
  try {
    const rows = sqlite.query("SELECT id, run_id, title, state, error, receipt_json FROM agent_runs WHERE session_id = ? ORDER BY updated_at DESC LIMIT 40").all(sessionId);
    report.runsDb = rows.map((r) => ({ ...r, receipt_json: undefined, failureKind: (() => { try { return JSON.parse(r.receipt_json || "{}").failureKind ?? null; } catch { return null; } })() }));
  } finally {
    sqlite.close();
  }

  const failures = report.failures;
  const capCalls = turn1.tools.filter((t) => t.name === "capability_list" || t.name === "capability_get");
  const capOk = capCalls.filter((t) => t.parsed && t.parsed.ok === true);
  if (!turn1.done || turn1.errors.length) failures.push(`演示回合未正常完成：done=${turn1.done} errors=${JSON.stringify(turn1.errors)}`);
  if (!turn1.tokenCount && !turn1.finalAnswer) failures.push("演示回合未观察到模型输出");
  if (!capCalls.length || !capOk.length) failures.push("模型未成功调用 capability_list / capability_get 查询能力信息");
  if (turn1.toolNames.includes("tool_search") === false) report.noteNoToolSearchTurn1 = true;
  const firstMaterialCheck = turn1.toolNames.findIndex((n) => n === "material_list" || n === "material_research" || n === "material_get");
  const firstExternal = turn1.toolNames.findIndex((n) => n === "web_search" || n === "web_fetch" || n === "deck_assets");
  if (firstMaterialCheck < 0) failures.push("模型未先查当前会话材料（material_list/material_research/material_get）");
  if (firstExternal >= 0 && firstMaterialCheck > firstExternal) failures.push("模型在查材料库之前就调用了外部检索");
  if (!turn1.toolNames.includes("object_search")) failures.push("模型未调用 object_search 查询会话对象/文档记录");
  if (!deckDoc || (deckDoc.revision ?? 0) < 1) failures.push("Deck 统一文档未落库或 revision < 1");
  const lastDeckToolRev = turn1.tools.filter((t) => (t.name === "deck_apply" || t.name === "deck_create") && typeof t.parsed?.revision === "number").map((t) => t.parsed.revision).at(-1);
  if (deckDoc && typeof lastDeckToolRev === "number" && deckDoc.revision !== lastDeckToolRev) {
    failures.push(`统一文档 revision(${deckDoc.revision}) 与模型收到的 deck_apply/deck_create revision(${lastDeckToolRev}) 不一致（两套计数分叉）`);
  }
  if (!Array.isArray(report.docSummary?.documents) || !report.docSummary.documents.some((d) => d.kind === "deck" && d.payload === undefined)) {
    failures.push("GET /api/docs 未返回不含 payload 的 deck 文档摘要");
  }
  if (!ui1.deckPaneVisible) failures.push("真实演示面板未在前端打开/可见");
  if (turn1.toolNames.includes("deck_apply") || turn1.toolNames.includes("deck_create")) {
    if (!turn1.tools.some((t) => (t.name === "deck_apply" || t.name === "deck_create") && t.parsed?.ok === true)) {
      failures.push("deck_create / deck_apply 未收到 ok:true 成功回执");
    }
  }

  const missCalls = turn2.tools.filter((t) => t.name === "material_get" && JSON.stringify(t.input || {}).includes(MISSING_ID));
  const allMissGetCalls = turn2.tools.filter((t) => t.name === "material_get");
  if (!turn2.done || turn2.errors.length) failures.push(`失败排查回合未正常完成：done=${turn2.done} errors=${JSON.stringify(turn2.errors)}`);
  if (!missCalls.length && !allMissGetCalls.some((t) => JSON.stringify(t.input || {}).includes(MISSING_ID))) failures.push("模型未对指定失效 id 调用 material_get");
  const missCount = allMissGetCalls.filter((t) => JSON.stringify(t.input || {}).includes(MISSING_ID)).length;
  if (missCount > 2) failures.push(`模型对同一个无效材料 id 盲目重试了 ${missCount} 次`);
  const missEnd = allMissGetCalls.find((t) => t.parsed && t.parsed.ok === false);
  if (!missEnd || missEnd.parsed.failureKind !== "invalid_input" || missEnd.parsed.retryable !== false || !missEnd.parsed.hint) {
    failures.push(`material_get 未返回 invalid_input/retryable=false/hint 的结构化失败回执：${JSON.stringify(missEnd?.parsed || allMissGetCalls.map((t) => t.output?.slice(0, 200)))}`);
  }
  if (!missEnd?.toolData || missEnd.toolData.ok !== false || missEnd.toolData.failureKind !== "invalid_input") {
    failures.push(`material_get 的 WS tool_data 未携带 ok:false 与 failureKind（持久化失败回执依据）：${JSON.stringify(missEnd?.toolData)}`);
  }
  if (!turn2.toolNames.includes("run_status")) failures.push("模型未调用 run_status 查询运行记录");
  const runStatusCall = turn2.tools.find((t) => t.name === "run_status" && t.parsed && t.parsed.ok !== false);
  if (runStatusCall && !JSON.stringify(runStatusCall.parsed).includes("failed")) failures.push("run_status 返回结果中未包含 failed 状态的 run");
  const failedDbRun = report.runsDb.find((r) => r.state === "failed" && String(r.title || "").includes("material_get"));
  if (!failedDbRun || failedDbRun.failureKind !== "invalid_input") {
    failures.push(`SQLite agent_runs 未落 failed 的 material_get 记录或缺 failureKind：${JSON.stringify(report.runsDb.filter((r) => r.state === "failed"))}`);
  }
  if (!turn2.finalAnswer.toLowerCase().includes("invalid_input")) failures.push(`模型最终答复未正确识别 failureKind=invalid_input：${turn2.finalAnswer.slice(0, 300)}`);
  if (report.consoleErrors.length) failures.push(`渲染进程出现 ${report.consoleErrors.length} 条 console error`);

  await runCommand("finish", {}, 15_000).catch(() => {});
  report.ok = failures.length === 0;
}

main().catch((error) => {
  report.failures.push(`脚本异常：${error?.stack || error}`);
  report.ok = false;
}).finally(async () => {
  try { ws?.close(); } catch { /* */ }
  try { if (driver && driver.exitCode === null) await runCommand("finish", {}, 5_000).catch(() => {}); } catch { /* */ }
  killTree(driver);
  killTree(backend);
  if (ctrlServer) ctrlServer.close();
  await new Promise((r) => setTimeout(r, 500));
  if (!KEEP_TEMP) {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* */ }
    try { fs.rmSync(workspaceDir, { recursive: true, force: true }); } catch { /* */ }
  } else {
    console.log(`保留临时目录：data=${dataDir} workspace=${workspaceDir}`);
  }
  if (!report.ok && !KEEP_TEMP) console.log("隔离后端日志尾部（已脱敏）：\n" + cleanBackendLog(backendOut.slice(-3500)));
  console.log("MODEL_CAPABILITY_FLOW_RESULT " + JSON.stringify(report, null, 2));
  console.log(report.ok ? "\nR14 真实模型能力与失败协议验收通过" : "\nR14 真实模型能力与失败协议验收未通过");
  process.exit(report.ok ? 0 : 1);
});
