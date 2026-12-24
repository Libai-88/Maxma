#!/usr/bin/env bun
/**
 * R13 真实模型闭环验收：模型在真实 Electron 中从 UI 输入发起工具调用，脚本不直接调用任何业务工具。
 * 运行：bun scripts/verify-model-material-flow.mjs [--model auto/deepseek-v4.1-flash]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argValue = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
};
const PROVIDER_ID = argValue("--provider", process.env.R13_PROVIDER || "magpie");
const MODEL_NAME = argValue("--model", process.env.R13_MODEL || "auto/deepseek-v4.1-flash");
const BACKEND_PORT = Number(process.env.BACKEND_PORT || 8196);
const ORIGIN = `http://127.0.0.1:${BACKEND_PORT}`;
const TURN_TIMEOUT_MS = Number(process.env.MODEL_TURN_TIMEOUT_MS || 540_000);
const KEEP_TEMP = process.env.KEEP_TEMP === "1";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r13-model-data-"));
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r13-model-ws-"));
fs.writeFileSync(path.join(workspaceDir, "README.md"), "R13 model material flow workspace\n", "utf8");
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

function findMaterialRefs(node, out = new Set()) {
  if (Array.isArray(node)) { for (const item of node) findMaterialRefs(item, out); return out; }
  if (!node || typeof node !== "object") return out;
  if (typeof node.materialId === "string" && node.materialId.trim()) out.add(node.materialId.trim());
  for (const value of Object.values(node)) {
    if (typeof value === "string" && value.startsWith("material://")) out.add(value.slice("material://".length));
    else findMaterialRefs(value, out);
  }
  return out;
}

function runbookMaterialIds(payload) {
  const runbook = payload && typeof payload === "object" ? payload.runbook : null;
  const ids = new Set();
  for (const item of runbook?.research || []) {
    for (const id of item?.materialIds || []) if (typeof id === "string") ids.add(id);
  }
  for (const id of runbook?.researchMaterialIds || []) if (typeof id === "string") ids.add(id);
  return { runbook, ids };
}

let currentTurn = null;
function openObserver(sessionId) {
  return new Promise((resolve, reject) => {
    const wsUrl = ORIGIN.replace(/^http/, "ws") + `/ws/chat/${encodeURIComponent(sessionId)}`;
    ws = new WebSocket(wsUrl, cachedToken);
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; reject(new Error("observer WS hello timeout")); } }, 15_000);
    ws.addEventListener("error", (event) => { if (!settled) { settled = true; clearTimeout(timer); reject(new Error("observer WS error")); } });
    ws.addEventListener("message", async ({ data }) => {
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
      const pushTool = (rec) => { turn.toolOrder.push(rec); turn.tools.push(rec); };
      if (frame.type === "tool_start") {
        const id = String(p.tool_call_id || `${p.tool_name}-${turn.toolOrder.length}`);
        const rec = { toolCallId: id, name: String(p.tool_name || ""), input: parseJsonText(p.input) ?? String(p.input ?? "").slice(0, 1200), at: Date.now(), end: null };
        turn.byId.set(id, rec);
        pushTool(rec);
      } else if (frame.type === "tool_end") {
        const id = p.tool_call_id ? String(p.tool_call_id) : null;
        const rec = (id && turn.byId.get(id)) || [...turn.tools].reverse().find((item) => item.name === p.tool_name && !item.end);
        if (rec) {
          rec.end = Date.now();
          rec.elapsedMs = rec.end - rec.at;
          const rawOut = String(p.output ?? "");
          rec.output = rawOut;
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
      } else if (frame.type === "deck_command") {
        turn.onlineCommands.deck.push(String(p.action || ""));
      } else if (frame.type === "canvas_command") {
        turn.onlineCommands.canvas.push(String(p.action || ""));
      } else if (frame.type === "llm_usage") {
        turn.llmUsage.push({ model: p.model ?? null, provider: p.provider ?? null, inputTokens: p.input_tokens ?? p.inputTokens ?? null, outputTokens: p.output_tokens ?? p.outputTokens ?? null });
      } else if (frame.type === "token") {
        turn.tokenCount = (turn.tokenCount || 0) + 1;
      } else if (frame.type === "answer") {
        turn.answers = turn.answers || [];
        turn.answers.push(String(p.content || "").slice(0, 800));
      } else if (frame.type === "ask_user") {
        turn.askUserEvents.push({ question: String(p.question || "").slice(0, 200), options: p.options || [] });
      } else if (frame.type === "error") {
        if (p.code !== "BUSY") {
          turn.errors.push({ code: String(p.code || ""), message: String(p.message || "").slice(0, 400) });
          if (turn.fatalResolve) {
            const resolveOnce = turn.fatalResolve;
            turn.fatalResolve = null;
            setTimeout(resolveOnce, 1_500);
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
let cachedToken = "";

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
  const tools = [];
  currentTurn = {
    index, startedAt: Date.now(), tools, toolOrder: [], byId: new Map(),
    toolErrors: [], onlineCommands: { deck: [], canvas: [] }, llmUsage: [], askUserEvents: [], errors: [],
    done: false, fatalResolve: null,
  };
  const donePromise = new Promise((resolve) => { currentTurn.fatalResolve = resolve; });
  console.log(`[model-flow] turn ${index} sending prompt...`);
  const sendResult = await runCommand("send_prompt", { text: prompt }, 120_000);
  currentTurn.sentAt = Date.now();
  const progressTimer = setInterval(() => {
    const t = currentTurn;
    if (t && !t.done) console.log(`[model-flow] turn ${index} running ${(Date.now() - t.startedAt) / 1000 | 0}s tools=[${t.tools.map((x) => x.name).join(",")}] lastTool=${t.tools.at(-1)?.name ?? "-"} researchDone=${t.tools.filter((x) => x.name === "material_research" && x.end).length}`);
  }, 20_000);
  await Promise.race([
    donePromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Turn ${index} timed out after ${TURN_TIMEOUT_MS}ms; tools so far: ${tools.map((t) => t.name).join(", ")}; errors: ${JSON.stringify(currentTurn.errors)}`)), TURN_TIMEOUT_MS)),
  ]);
  clearInterval(progressTimer);
  console.log(`[model-flow] turn ${index} finished done=${currentTurn.done} errors=${JSON.stringify(currentTurn.errors)} tools=${currentTurn.tools.map((t) => t.name).join(",")}`);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const snapshot = {
    index,
    done: currentTurn.done,
    donePayload: currentTurn.donePayload ?? null,
    durationMs: Date.now() - currentTurn.startedAt,
    toolNames: currentTurn.tools.map((t) => t.name),
    tokenCount: currentTurn.tokenCount || 0,
    answers: currentTurn.answers || [],
    tools: currentTurn.tools.map(({ name, input, output, innerOutput, parsed, elapsedMs, toolCallId }) => ({ name, input, output: (innerOutput || output || "").slice(0, 12_000), parsed, elapsedMs, toolCallId })),
    toolErrors: currentTurn.toolErrors,
    onlineCommands: currentTurn.onlineCommands,
    llmUsage: currentTurn.llmUsage,
    askUserEvents: currentTurn.askUserEvents,
    errors: currentTurn.errors,
  };
  currentTurn = null;
  return { snapshot, sendResult };
}

const report = {
  ok: false, providerId: PROVIDER_ID, modelName: MODEL_NAME, sessionId: "", preseededTextMaterialId: "",
  failures: [], turns: [], publicImage: null, deck: null, canvas: null, screenshots: {}, consoleErrors: [],
};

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
  const putOnboarding = await api("/api/onboarding/state", "PUT", { completed: true, preferences: { displayName: "R13验收", language: "zh-CN", workspace: "personal" } });
  if (putOnboarding.status !== 200) throw new Error(`onboarding failed HTTP ${putOnboarding.status}`);

  const providers = (await api("/api/providers")).body;
  const providerList = Array.isArray(providers) ? providers : providers.providers || [];
  const magpie = providerList.find((item) => item.id === PROVIDER_ID);
  if (!magpie) throw new Error(`隔离后端没有渠道 ${PROVIDER_ID}`);
  const models = magpie.models || [];
  const modelAvailable = Array.isArray(models) ? models.some((m) => (typeof m === "string" ? m : m.id) === MODEL_NAME) : true;
  report.modelAvailableInProvider = modelAvailable;
  if (!modelAvailable) throw new Error(`渠道 ${PROVIDER_ID} 模型列表不含 ${MODEL_NAME}`);

  const created = await api("/api/sessions", "POST", { cwd: workspaceDir });
  const sessionId = created.body.session_id;
  if (created.status !== 200 && created.status !== 201) throw new Error(`create session HTTP ${created.status}: ${JSON.stringify(created.body)}`);
  report.sessionId = sessionId;
  const perm = await api(`/api/sessions/${encodeURIComponent(sessionId)}/permission-mode`, "PUT", { permission_mode: "auto" });
  if (perm.status !== 200) throw new Error(`set permission-mode HTTP ${perm.status}: ${JSON.stringify(perm.body)}`);

  const preseed = await api(`/api/materials?session_id=${encodeURIComponent(sessionId)}`, "POST", {
    kind: "text",
    title: "LHC 环形加速器关键参数速查（预置材料）",
    source: "用户提供：LHC 参数速查预置材料",
    content: "LHC（大型强子对撞机）主环形隧道周长约 26.7 公里（通常约称 27 公里），隧道位于瑞士与法国边境地下，埋深约 45 米至 175 米。四个主要探测器点是 ATLAS、CMS、ALICE 和 LHCb。关键词：LHC、环形隧道、周长、26.7 公里、埋深。",
  });
  if (preseed.status !== 201) throw new Error(`preseed material HTTP ${preseed.status}: ${JSON.stringify(preseed.body)}`);
  report.preseededTextMaterialId = preseed.body.material.id;
  const textMaterialId = report.preseededTextMaterialId;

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
  let driverErr = "";
  driver.stderr.on("data", (c) => { driverErr = (driverErr + String(c)).slice(-20_000); });
  driver.stdout.on("data", () => {});

  const deckPrompt = [
    "请在工作台的「演示」面板帮我做一份简短的 2 页演示，主题是「LHC 主环隧道参数与实景」。",
    "第 1 页讲主环隧道周长和埋深参数（这些数据我前面已经放进本会话的材料库里了），第 2 页配一张 LHC 或 CERN 的公网真实图片。",
    "要求：1）开始前先查本会话材料库，已有资料直接复用，只有缺的那部分才联网；2）公网图片请通过材料库检索入库（material_research 的图片检索）并在幻灯片里直接传它返回的 materialId，不要另存成工作区图片路径；",
    "3）受众是内部技术评审，风格简洁，需求已明确，不要再用 ask_user 问我；大纲确认卡出现时正常发起确认，由用户点击确认。",
    "完成后不用导出文件，也不用 visual 渲染检查，直接用两三句话告诉我用到的 materialId。",
  ].join("");

  const canvasPrompt = [
    "接着用右侧「画布」面板做一张 16:9 横版封面海报，主题是「走进 LHC 隧道」。",
    "海报文字里写上 LHC 主环隧道周长约 27 公里这个参数，主视觉图请直接复用刚才演示里已经入库的那张公网图片。",
    "要求：先查本会话材料库再决定是否需要联网；如果材料库已有这个参数和这张图，就不要联网重复搜索或下载，图片插入画布时直接用同一个 materialId（不要传临时文件路径）。",
    "需求已明确，不要再用 ask_user 问我；方案确认卡出现时正常发起确认，由用户点击确认。完成后不用导出文件，直接简短告诉我海报用了哪个 materialId。",
  ].join("");

  const turn1 = await runModelTurn(1, deckPrompt);
  report.turns.push(turn1.snapshot);
  const deckDocRes = await api(`/api/docs/deck?session_id=${encodeURIComponent(sessionId)}`);
  const deckDoc = deckDocRes.body.document || null;
  const deckUi = await runCommand("collect", {}, 30_000);
  report.deck = { httpStatus: deckDocRes.status, revision: deckDoc?.revision ?? null, payload: deckDoc?.payload ?? null, ui: deckUi };

  const turn2 = await runModelTurn(2, canvasPrompt);
  report.turns.push(turn2.snapshot);
  const canvasDocRes = await api(`/api/docs/canvas?session_id=${encodeURIComponent(sessionId)}`);
  const canvasDoc = canvasDocRes.body.document || null;
  const canvasUi = await runCommand("collect", {}, 30_000);
  report.canvas = { httpStatus: canvasDocRes.status, revision: canvasDoc?.revision ?? null, payload: canvasDoc?.payload ?? null, ui: canvasUi };
  report.consoleErrors = [...(deckUi.consoleErrors || []), ...(canvasUi.consoleErrors || [])];
  report.consoleWarnings = [...(deckUi.consoleWarnings || []), ...(canvasUi.consoleWarnings || [])];

  const allMaterialsRes = await api(`/api/materials?session_id=${encodeURIComponent(sessionId)}&limit=200`);
  const materialList = allMaterialsRes.body.materials || [];
  const imageIndex = materialList.filter((m) => m.kind === "image");

  // 评估演示回合
  const failures = report.failures;
  const t1 = report.turns[0];
  const t1ResearchCalls = t1.tools.filter((t) => t.name === "material_research" && t.parsed && typeof t.parsed === "object");
  const externalToolNames = new Set(["web_search", "web_fetch", "deck_assets", "browser_navigate"]);
  const materialToolNames = new Set(["material_research", "material_list", "material_get"]);
  const firstExternalIdx = t1.toolNames.findIndex((n) => externalToolNames.has(n));
  const firstMaterialCheckIdx = t1.toolNames.findIndex((n) => materialToolNames.has(n));
  const firstResearchIdx = firstMaterialCheckIdx;
  const localTextReadByModel = t1.tools.some((t) =>
    (t.name === "material_get" && t.input?.id === textMaterialId)
    || (t.name === "material_list" && JSON.stringify(t.parsed || {}).includes(textMaterialId))
    || (t.name === "material_research" && (t.parsed?.matchedMaterialIds || []).includes(textMaterialId)));

  if (!t1.done) failures.push("演示回合未收到非取消 done");
  if (t1.errors.length) failures.push(`演示回合出现错误帧: ${JSON.stringify(t1.errors)}`);
  if (!t1.answers.length && t1.tokenCount === 0) failures.push("演示回合未观察到模型 token/answer 帧（未证明真实模型推理）");
  if (firstResearchIdx < 0) failures.push("演示回合模型未调用任何材料查询工具（material_research/material_list/material_get）");
  if (firstExternalIdx >= 0 && firstResearchIdx > firstExternalIdx) failures.push("演示回合在查询材料库之前就调用了外部检索工具");
  if (!localTextReadByModel) failures.push("演示回合模型未通过材料工具复用预置的本地文字材料");
  if (!t1ResearchCalls.length) failures.push("演示回合模型未调用 material_research（公网图片缺口未走材料研究入库）");

  // 找出演示引用的公网图片材料：必须是真实公网来源、已下载、被模型通过 material_research 返回，且 Deck 文档引用其 materialId。
  const researchImageIds = new Set(t1ResearchCalls.flatMap((t) => t.parsed.materialIds || []));
  const candidates = imageIndex.filter((m) => researchImageIds.has(m.id) && /^https:\/\/commons\.wikimedia\.org\/wiki\//.test(m.source || ""));
  const deckRefs = deckDoc?.payload ? findMaterialRefs(deckDoc.payload) : new Set();
  const chosen = candidates.find((m) => deckRefs.has(m.id)) || candidates[0] || null;
  report.publicImage = chosen;
  if (!chosen) {
    failures.push(`未找到带 Commons 来源页 URL、由 material_research 返回且被演示引用的公网图片材料（候选图片索引数=${imageIndex.length}）`);
  } else {
    const full = (await api(`/api/materials/${encodeURIComponent(chosen.id)}?session_id=${encodeURIComponent(sessionId)}`)).body.material;
    const encodedBytes = typeof full?.content === "string" && full.content.includes(",") ? Buffer.from(full.content.split(",")[1], "base64").length : 0;
    report.publicImageDetail = { id: chosen.id, title: full?.title, source: full?.source, summary: full?.summary, imageBytes: encodedBytes, mime: full?.content?.slice(0, 24) };
    if (!full || !full.content.startsWith("data:image/") || encodedBytes < 1000) failures.push("公网图片材料正文不是有效的大于 1KB 的 image data URL");
    if (!/作者：.+；许可：/.test(full.summary || "") || (full.summary || "").includes("许可：未标注")) failures.push("公网图片材料 summary 缺少作者或许可信息");
    if (!deckRefs.has(chosen.id)) failures.push("Deck 统一文档未直接引用公网图片的 materialId");
  }

  if (!deckDoc || (deckDoc.revision ?? 0) < 1) failures.push("Deck 统一文档未落库或 revision 无效");
  if (deckDoc?.payload && JSON.stringify(deckDoc.payload).includes("data:image/")) failures.push("Deck 文档中仍内嵌了 data:image base64");
  const deckRunbook = deckDoc?.payload ? runbookMaterialIds(deckDoc.payload) : { runbook: null, ids: new Set() };
  report.deck.runbookSummary = deckRunbook.runbook ? { stage: deckRunbook.runbook.stage, researchCount: (deckRunbook.runbook.research || []).length, materialIds: [...deckRunbook.ids] } : null;
  if (!deckRunbook.runbook || deckRunbook.ids.size === 0) failures.push("Deck runbook 未写入材料研究记录及 materialIds");
  if (chosen && !deckRunbook.ids.has(chosen.id)) failures.push("Deck runbook 研究记录未包含公网图片 materialId");
  if (t1.onlineCommands.deck.length === 0) failures.push("未观察到服务端发往渲染层的 deck_command（可能走了无面板回退）");
  if (!deckUi.deckPaneVisible) failures.push("验收采集时真实演示面板未可见");

  // 评估画布回合：跨面板复用同一 materialId
  const t2 = report.turns[1];
  const t2ResearchCalls = t2.tools.filter((t) => t.name === "material_research" && t.parsed && typeof t.parsed === "object");
  const contextToolNames = new Set([...materialToolNames, "canvas_read", "deck_read"]);
  const t2FirstExternal = t2.toolNames.findIndex((n) => externalToolNames.has(n));
  const t2FirstResearch = t2.toolNames.findIndex((n) => contextToolNames.has(n));
  if (!t2.done) failures.push("画布回合未收到非取消 done");
  if (t2.errors.length) failures.push(`画布回合出现错误帧: ${JSON.stringify(t2.errors)}`);
  if (t2FirstResearch < 0) failures.push("画布回合模型未调用材料或面板研究上下文工具先查会话材料");
  if (t2FirstExternal >= 0 && t2FirstResearch > t2FirstExternal) failures.push("画布回合在查材料库之前就调用了外部检索工具");
  if (chosen) {
    const t2SawImageFromLibrary = t2ResearchCalls.some((t) => (t.parsed.matchedMaterialIds || []).includes(chosen.id) || (t.parsed.materialIds || []).includes(chosen.id))
      || t2.tools.some((t) => (t.name === "material_get" && t.input?.id === chosen.id)
        || (t.name === "material_list" && JSON.stringify(t.parsed || {}).includes(chosen.id))
        || ((t.name === "canvas_read" || t.name === "deck_read") && (t.parsed?.runbook?.researchMaterialIds || []).includes(chosen.id)));
    if (!t2SawImageFromLibrary) failures.push("画布回合模型未从当前会话材料中查到演示用过的公网图片 materialId");
    const sameSourceCount = imageIndex.filter((m) => m.source === chosen.source).length;
    if (sameSourceCount !== 1) failures.push(`同一公网来源的图片材料出现重复（数量=${sameSourceCount}）`);
    const canvasRefs = canvasDoc?.payload ? findMaterialRefs(canvasDoc.payload) : new Set();
    if (!canvasRefs.has(chosen.id)) failures.push("Canvas 统一文档未复用演示的公网图片 materialId");
    const canvasRunbook = canvasDoc?.payload ? runbookMaterialIds(canvasDoc.payload) : { runbook: null, ids: new Set() };
    report.canvas.runbookSummary = canvasRunbook.runbook ? { stage: canvasRunbook.runbook.stage, researchCount: (canvasRunbook.runbook.research || []).length, materialIds: [...canvasRunbook.ids] } : null;
    if (!canvasRunbook.runbook || !canvasRunbook.ids.has(chosen.id)) failures.push("Canvas runbook 研究记录未包含复用的公网图片 materialId");
  }
  if (!canvasDoc || (canvasDoc.revision ?? 0) < 1) failures.push("Canvas 统一文档未落库或 revision 无效");
  if (canvasDoc?.payload && JSON.stringify(canvasDoc.payload).includes("data:image/")) failures.push("Canvas 文档中仍内嵌了 data:image base64");
  if (t2.onlineCommands.canvas.length === 0) failures.push("未观察到服务端发往渲染层的 canvas_command（可能走了无面板回退）");
  if (!canvasUi.canvasPaneVisible) failures.push("验收采集时真实画布面板未可见");

  if (t2.toolNames.some((n) => n === "web_search" || n === "web_fetch" || n === "deck_assets")) {
    failures.push("画布回合在材料已复用的情况下仍额外调用了 web_search/web_fetch/deck_assets");
  }
  if (report.consoleErrors.length) failures.push(`渲染控制台出现 ${report.consoleErrors.length} 条错误`);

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
  if (!report.ok && !KEEP_TEMP) {
    console.log("隔离后端日志尾部（已脱敏）：\n" + cleanBackendLog(backendOut.slice(-3500)));
  }
  const printable = {
    ok: report.ok,
    model: report.modelName,
    sessionId: report.sessionId,
    preseededTextMaterialId: report.preseededTextMaterialId,
    failures: report.failures,
    publicImageDetail: report.publicImageDetail || report.publicImage || null,
    turns: report.turns.map((t) => ({
      index: t.index, done: t.done, durationMs: t.durationMs, toolNames: t.toolNames, tokenCount: t.tokenCount, finalAnswer: (t.answers || []).at(-1) || "",
      materialResearch: t.tools.filter((x) => x.name === "material_research").map((x) => x.parsed ? { status: x.parsed.status, researched: x.parsed.researched, matched: x.parsed.matchedMaterialIds, added: x.parsed.addedMaterialIds, materialIds: x.parsed.materialIds, gaps: x.parsed.gaps, errors: x.parsed.errors } : { raw: x.output?.slice(0, 300) }),
      applyCalls: t.tools.filter((x) => x.name === "deck_apply" || x.name === "canvas_apply").map((x) => ({ ok: x.parsed?.ok ?? null, error: x.parsed?.error ?? null, revision: x.parsed?.revision ?? null, argsOps: (x.input?.operations || []).map((op) => op.op + (op.materialId ? `(${op.materialId})` : "")), elapsedMs: x.elapsedMs })),
      onlineCommands: t.onlineCommands, llmUsageCount: t.llmUsage.length, errors: t.errors, toolErrors: t.toolErrors, askUserCount: t.askUserEvents.length,
    })),
    deck: report.deck ? { httpStatus: report.deck.httpStatus, revision: report.deck.revision, deckPaneVisible: report.deck.ui?.deckPaneVisible, materialRefs: report.deck.payload ? [...findMaterialRefs(report.deck.payload)] : [], runbookSummary: report.deck.runbookSummary, artifactIdentifiers: report.deck.ui?.artifactIdentifiers } : null,
    canvas: report.canvas ? { httpStatus: report.canvas.httpStatus, revision: report.canvas.revision, canvasPaneVisible: report.canvas.ui?.canvasPaneVisible, materialRefs: report.canvas.payload ? [...findMaterialRefs(report.canvas.payload)] : [], runbookSummary: report.canvas.runbookSummary, artifactIdentifiers: report.canvas.ui?.artifactIdentifiers } : null,
    interactions: report.canvas?.ui?.interactions || report.deck?.ui?.interactions || [],
    consoleErrors: report.consoleErrors,
    consoleWarnings: report.consoleWarnings || [],
  };
  console.log("MODEL_MATERIAL_FLOW_RESULT " + JSON.stringify(printable, null, 2));
  console.log(report.ok ? "\n真实模型材料优先闭环验收通过" : "\n真实模型材料优先闭环验收未通过");
  process.exit(report.ok ? 0 : 1);
});
