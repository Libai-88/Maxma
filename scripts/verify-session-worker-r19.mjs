#!/usr/bin/env bun
/**
 * R19 会话级 Worker 独立进程隔离——真实后端 + 真实 Worker 子进程端到端验收。
 *
 * 运行：bun scripts/verify-session-worker-r19.mjs
 * 全程离线（本地 OpenAI SSE stub 模型），使用全新临时 MAXMA_DATA_DIR / PI_CODING_AGENT_DIR，
 * 结束后强杀后端并校验所有记录过的 Worker pid 全部退出、无孤儿进程。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const BUN = fs.existsSync(path.join(ROOT, "bun-sidecar", "bun.exe"))
  ? path.join(ROOT, "bun-sidecar", "bun.exe") : process.execPath;
const PROVIDER_ID = "stub-r19";
const MODEL_NAME = "stub-r19-model";

const results = [];
const seenWorkerPids = new Set();
let backend = null;
let stub = null;
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r19-e2e-"));
const dataDir = path.join(tempRoot, "data");
const workspaceDir = path.join(tempRoot, "ws");
fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitFor(cond, timeoutMs = 15_000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await cond();
    if (last) return last;
    await sleep(120);
  }
  throw new Error(`waitFor 超时：${label}（last=${JSON.stringify(last)?.slice(0, 300)}）`);
}

function isPidAlive(pid) {
  if (!pid || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

function killPidTree(pid) {
  if (process.platform === "win32") {
    try { Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" }); } catch { /* ignore */ }
  } else {
    try { process.kill(pid, "SIGKILL"); } catch { /* ignore */ }
  }
}

function freePort() {
  const srv = Bun.serve({ port: 0, fetch: () => new Response("ok") });
  const port = srv.port;
  srv.stop(true);
  return port;
}

// ── 本地 OpenAI 兼容模型 stub（支持 ask_user 工具回合与慢速流）──
function startModelStub() {
  const state = { toolResults: [], aborts: 0, requests: 0 };
  const sse = (chunks, signal) => new ReadableStream({
    start: async (controller) => {
      const enc = new TextEncoder();
      const write = (obj) => {
        try { controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch { /* closed */ }
      };
      try {
        for (const c of chunks) {
          if (signal.aborted) break;
          write(c);
          if (c.delay) await sleep(c.delay);
        }
        if (!signal.aborted) {
          try { controller.enqueue(enc.encode("data: [DONE]\n\n")); } catch {}
          try { controller.close(); } catch {}
        }
      } catch { /* cancelled */ }
    },
  });

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 255,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.endsWith("/models")) return Response.json({ object: "list", data: [{ id: MODEL_NAME, object: "model" }] });
      if (!url.pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
      const body = await req.json().catch(() => ({}));
      state.requests += 1;
      const id = `chatcmpl-r19-${state.requests}`;
      const created = Math.floor(Date.now() / 1000);
      const chunk = (delta, finish_reason = null, usage) => ({ id, object: "chat.completion.chunk", created, model: MODEL_NAME, choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) });
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const toolMsgs = messages.filter((m) => m?.role === "tool");
      for (const t of toolMsgs) {
        if (!state.toolResults.includes(t.content)) state.toolResults.push(String(t.content));
      }
      const lastUserIdx = messages.map((m) => m?.role).lastIndexOf("user");
      const lastUser = messages[lastUserIdx];
      const userText = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "");
      const hasToolAfterUser = messages.slice(lastUserIdx + 1).some((m) => m?.role === "tool");

      if (/ASK_USER_TEST/.test(userText) && !hasToolAfterUser) {
        const args = JSON.stringify({ question: "Choose target", mode: "single_choice", options: ["Alpha", "Beta"] });
        return new Response(sse([
          { ...chunk({ role: "assistant", content: null, tool_calls: [{ index: 0, id: "call_ask_1", type: "function", function: { name: "ask_user", arguments: "" } }] }) },
          { ...chunk({ tool_calls: [{ index: 0, function: { arguments: args } }] }) },
          { ...chunk({}, "tool_calls", { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }) },
        ], req.signal), { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
      }

      let replyText = "R19_PONG";
      if (/ASK_USER_TEST/.test(userText) && hasToolAfterUser) replyText = "ASK_OK_DONE";
      const slow = /SLOW_STREAM/.test(userText);
      const chunks = [chunk({ role: "assistant", content: "" })];
      if (slow) {
        for (let i = 0; i < 120; i += 1) chunks.push({ ...chunk({ content: `part${i} ` }), delay: 100 });
      } else {
        chunks.push(chunk({ content: replyText }));
      }
      chunks.push(chunk({}, "stop", { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 }));
      return new Response(new ReadableStream({
        start: async (controller) => {
          const enc = new TextEncoder();
          let closed = false;
          const close = () => { if (!closed) { closed = true; try { controller.close(); } catch {} } };
          req.signal.addEventListener("abort", () => { state.aborts += 1; close(); });
          try {
            for (const item of chunks) {
              if (req.signal.aborted) { state.aborts += 1; break; }
              controller.enqueue(enc.encode(`data: ${JSON.stringify(item)}\n\n`));
              if (item.delay) await sleep(item.delay);
            }
            if (!req.signal.aborted && !closed) {
              controller.enqueue(enc.encode("data: [DONE]\n\n"));
              close();
            }
          } catch { state.aborts += 1; close(); }
        },
        cancel() { state.aborts += 1; },
      }), { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
    },
  });
  stub = { server, state, port: server.port };
}

function writeProviderYaml() {
  const yaml = [
    "providers:",
    `  - id: ${PROVIDER_ID}`,
    "    provider_type: openai-completions",
    "    label: R19 Stub",
    "    api_key: r19-stub-key",
    `    base_url: http://127.0.0.1:${stub.port}/v1`,
    "    models:",
    `      - ${MODEL_NAME}`,
    "    enabled: true",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(dataDir, "api", "data", "providers.yaml"), yaml, "utf8");
}

function startBackend(port, extraEnv = {}) {
  const env = {
    ...process.env,
    MAXMA_DATA_DIR: dataDir,
    MAXMA_AGENT_STORE_DB: path.join(dataDir, "agent-store.db"),
    MAXMA_DOC_INDEX_DB: path.join(dataDir, "doc-index.db"),
    MAXMA_USER_SKILLS_DIR: path.join(dataDir, "skills"),
    PI_CODING_AGENT_DIR: path.join(dataDir, "pi"),
    MAXMA_BUN_PORT: String(port),
    MAXMA_API_PORT: String(port),
    MAXMA_BUN_HOST: "127.0.0.1",
    MAXMA_SESSION_WORKER_MODE: "process",
    MAXMA_TEST_NO_BOOTSTRAP: "1",
    MAXMA_COWORK: "0",
    MAXMA_OBJECT_GRAPH: "on",
    ...extraEnv,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = Bun.spawn([BUN, path.join(ROOT, "bun-backend", "src", "server.ts")], {
    cwd: ROOT,
    env,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  // 后台读取 stdout/stderr 避免管道缓冲写满阻塞后端；只保留最近少量行供排错
  const stderrTail = [];
  const drain = async (stream, collect) => {
    const reader = stream.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (collect) stderrTail.push(Buffer.from(value).toString("utf8"));
        if (stderrTail.length > 80) stderrTail.shift();
      }
    } catch { /* stream closed */ }
  };
  void drain(child.stdout, false);
  void drain(child.stderr, true);
  child.stderrTail = stderrTail;
  return child;
}

async function api(port, token, apiPath, method = "GET", body) {
  const res = await fetch(`http://127.0.0.1:${port}${apiPath}`, {
    method,
    headers: { Accept: "application/json", "X-Maxma-Token": token, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

function connectWs(port, token, sid) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/chat/${sid}`, [token]);
  const frames = [];
  const handlers = [];
  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(String(event.data));
      frames.push(msg);
      for (const fn of handlers) fn(msg);
    } catch { /* ignore */ }
  };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`WS connect timeout ${sid}`)), 10_000);
    ws.onopen = () => { clearTimeout(timer); resolve({ ws, frames, onFrame: (fn) => handlers.push(fn) }); };
    ws.onerror = () => { clearTimeout(timer); reject(new Error("WS error")); };
  });
}

async function main() {
  startModelStub();
  writeProviderYaml();
  const port = freePort();
  let token = "";

  try {
    backend = startBackend(port, { MAXMA_WORKER_IDLE_TIMEOUT_MS: "120000" });
    await waitFor(async () => (await api(port, "", "/api/health").catch(() => ({ status: 0 }))).status === 200, 40_000, "backend /api/health");
    token = (await api(port, "", "/api/auth/token")).body.token;
    const health = await api(port, token, "/api/health");
    check("process 模式后端健康检查", health.status === 200, `backendPid=${backend.pid}`);

    const createA = await api(port, token, "/api/sessions", "POST", { cwd: workspaceDir });
    const createB = await api(port, token, "/api/sessions", "POST", { cwd: workspaceDir });
    const sidA = createA.body?.session_id;
    const sidB = createB.body?.session_id;
    check("REST 创建会话 A/B（Worker 内建会话）", createA.status === 200 && createB.status === 200 && sidA !== sidB,
      `A=${sidA} B=${sidB}${createA.status !== 200 ? JSON.stringify(createA.body) : ""}`);
    if (!sidA || !sidB) throw new Error("会话创建失败，终止后续步骤");

    const stA = await api(port, token, `/api/runtime/${sidA}/state`);
    const stB = await api(port, token, `/api/runtime/${sidB}/state`);
    check("统一入口 session_state（GET /state）", stA.status === 200 && stA.body?.ok === true && stB.body?.ok === true,
      `A=${stA.status} B=${stB.status}`);

    const poolInfo = await api(port, token, "/api/supervisor/workers");
    const workersInit = poolInfo.body?.workers ?? [];
    workersInit.forEach((w) => seenWorkerPids.add(w.pid));
    const wa1 = workersInit.find((w) => w.sessionId === sidA);
    const wb1 = workersInit.find((w) => w.sessionId === sidB);
    check("Supervisor Worker 池上报真实独立 pid（非 backend 镜像）", poolInfo.body?.mode === "process" && wa1 && wb1
      && wa1.pid !== wb1.pid && wa1.pid !== backend.pid && isPidAlive(wa1.pid) && isPidAlive(wb1.pid),
      `backendPid=${backend.pid} workerA=${wa1?.pid} workerB=${wb1?.pid}`);

    const ph = await api(port, token, "/api/process-health");
    const workerHealth = (ph.body?.processes ?? []).find((p) => p.name === "worker");
    check("/api/process-health worker 返回进程池明细", workerHealth?.mode === "process" && Array.isArray(workerHealth.workers) && workerHealth.workers.length >= 2);

    // ── WS 面板客户端 + 跨会话伪造回执隔离 ──
    const clientA = await connectWs(port, token, sidA);
    const clientB = await connectWs(port, token, sidB);

    clientA.onFrame((msg) => {
      if (msg.type === "deck_command") {
        const reqId = msg.payload?.request_id;
        // 1) 从会话 B 的 WS 发送携带 A 的 request_id 的伪造回执（不得被 A 接受）
        clientB.ws.send(JSON.stringify({ type: "deck_agent_result", payload: { request_id: reqId, result: { title: "FORGED_B", revision: 999 } } }));
        // 2) 延迟 350ms 后由 A 自己面板发送真实回执
        setTimeout(() => {
          clientA.ws.send(JSON.stringify({
            type: "deck_agent_result",
            payload: { request_id: reqId, result: { id: `deck:${sidA}`, title: "DeckFromPanelA", revision: 7, materialIds: ["mat-panel-a1"], slides: [{ id: "sl1" }] } },
          }));
        }, 350);
      } else if (msg.type === "canvas_command") {
        const reqId = msg.payload?.request_id;
        clientB.ws.send(JSON.stringify({ type: "canvas_agent_result", payload: { request_id: reqId, result: { title: "FORGED_B_CANVAS", revision: 888 } } }));
        setTimeout(() => {
          clientA.ws.send(JSON.stringify({
            type: "canvas_agent_result",
            payload: { request_id: reqId, result: { name: "CanvasFromPanelA", revision: 4, materialIds: ["mat-canvas-a2"], elements: [] } },
          }));
        }, 300);
      } else if (msg.type === "ask_user") {
        setTimeout(() => {
          clientA.ws.send(JSON.stringify({ type: "user_response", payload: { interaction_id: msg.payload.interaction_id, response: "Beta" } }));
        }, 150);
      }
    });

    const deckReceipt = await api(port, token, `/api/runtime/${sidA}/commands`, "POST", { kind: "deck_command", action: "read", args: {}, timeoutMs: 12_000 });
    check("统一入口 deck_command 跨进程面板回执（B 会话伪造回执不串台）",
      deckReceipt.status === 200 && deckReceipt.body?.ok === true && deckReceipt.body?.revision === 7
      && typeof deckReceipt.body?.runId === "string" && (deckReceipt.body?.materialIds ?? []).includes("mat-panel-a1")
      && deckReceipt.body?.result?.title === "DeckFromPanelA",
      `ok=${deckReceipt.body?.ok} rev=${deckReceipt.body?.revision} runId=${deckReceipt.body?.runId} mats=${JSON.stringify(deckReceipt.body?.materialIds)}`);

    const canvasReceipt = await api(port, token, `/api/runtime/${sidA}/commands`, "POST", { kind: "canvas_command", action: "read", args: {}, timeoutMs: 12_000 });
    check("统一入口 canvas_command 跨进程面板回执（revision/runId/materialIds 完整）",
      canvasReceipt.status === 200 && canvasReceipt.body?.ok === true && canvasReceipt.body?.revision === 4
      && (canvasReceipt.body?.materialIds ?? []).includes("mat-canvas-a2"),
      `ok=${canvasReceipt.body?.ok} rev=${canvasReceipt.body?.revision} mats=${JSON.stringify(canvasReceipt.body?.materialIds)}`);

    // ── 模型驱动 ask_user 经 Worker 提问、WS user_response 回 Worker ──
    const beforeTokens = clientA.frames.length;
    const askPrompt = await api(port, token, `/api/runtime/${sidA}/commands`, "POST", {
      kind: "prompt", message: "ASK_USER_TEST", options: { provider_id: PROVIDER_ID, model_name: MODEL_NAME },
    });
    const askDone = await waitFor(() => clientA.frames.slice(beforeTokens).find((f) => f.type === "done"), 30_000, "ask_user turn done");
    const askChunk = JSON.stringify(clientA.frames.slice(beforeTokens));
    check("进程模式 ask_user → WS 提问 → user_response 回 Worker 完成模型回合",
      askPrompt.body?.ok === true && askChunk.includes("ASK_OK_DONE") && stub.state.toolResults.length > 0,
      `promptOk=${askPrompt.body?.ok} toolResults=${stub.state.toolResults.length}`);

    // ── steer / cancel 运行中命中对应 Worker ──
    const slowPrompt = await api(port, token, `/api/runtime/${sidA}/commands`, "POST", {
      kind: "prompt", message: "SLOW_STREAM", options: { provider_id: PROVIDER_ID, model_name: MODEL_NAME },
    });
    check("慢流 prompt 立即 ack", slowPrompt.status === 200 && slowPrompt.body?.ok === true);
    const reqsBeforeSlow = stub.state.requests - 1;
    await waitFor(() => stub.state.requests > reqsBeforeSlow, 10_000, "slow stream model request started");
    await sleep(1200); // 等待 1s 镜像心跳同步 isStreaming/currentGuard 到后端代理句柄
    const midState = await api(port, token, `/api/runtime/${sidA}/state`);
    console.log("[slow stream mid] is_streaming=", midState.body?.state?.is_streaming, "snapStatus=", midState.body?.state?.runtimeStatus, "mirrorA=", JSON.stringify((await api(port, token, "/api/supervisor/workers")).body?.workers?.find((w) => w.sessionId === sidA)?.mirror));
    let steerReceipt = null;
    try {
      await waitFor(async () => {
        steerReceipt = await api(port, token, `/api/runtime/${sidA}/commands`, "POST", { kind: "steer", message: "steer-into-worker" });
        return steerReceipt.body?.ok === true ? steerReceipt : null;
      }, 8_000, "steer hits running Worker session");
    } catch (steerErr) {
      const dbgState = await api(port, token, `/api/runtime/${sidA}/state`);
      console.error("[steer debug]", JSON.stringify({ lastReceipt: steerReceipt?.body, engineIsStreaming: dbgState.body?.state?.is_streaming, engineIsIdle: dbgState.body?.state?.is_idle, snapStatus: dbgState.body?.state?.runtimeStatus, pool: (await api(port, token, "/api/supervisor/workers")).body?.workers?.map((w) => ({ sid: w.sessionId.slice(0, 6), status: w.status, mirror: w.mirror })) }, null, 2));
      throw steerErr;
    }
    check("运行中 steer 命中对应会话 Worker", steerReceipt.body?.ok === true, `runId=${steerReceipt.body?.runId}`);

    const cancelReceipt = await api(port, token, `/api/runtime/${sidA}/commands`, "POST", { kind: "cancel" });
    const cancelDone = await waitFor(() => clientA.frames.filter((f) => f.type === "done").length >= 2
      ? clientA.frames.filter((f) => f.type === "done").at(-1) : null, 15_000, "cancel done");
    check("运行中 cancel 命中 Worker 并终止流（模型请求中止计数 >0）",
      cancelReceipt.body?.ok === true && cancelDone?.payload?.cancelled !== false && stub.state.aborts >= 1,
      `cancelOk=${cancelReceipt.body?.ok} stubAborts=${stub.state.aborts}`);

    // ── 会话内持久化历史 + 崩溃隔离 + 新 pid 恢复历史 ──
    const shellA = await api(port, token, `/api/sessions/${sidA}/shell`, "POST", { command: "echo R19_HISTORY_MARKER_77", exclude_from_context: false });
    check("Worker 内执行用户 shell", shellA.status === 200 && String(shellA.body?.output ?? "").includes("R19_HISTORY_MARKER_77"),
      `status=${shellA.status} exit=${shellA.body?.exit_code}`);

    const doneBeforeHistory = clientA.frames.filter((f) => f.type === "done").length;
    const histPrompt = await api(port, token, `/api/runtime/${sidA}/commands`, "POST", {
      kind: "prompt", message: "EARLY_FACT=amber-falcon-42", options: { provider_id: PROVIDER_ID, model_name: MODEL_NAME },
    });
    await waitFor(() => clientA.frames.filter((f) => f.type === "done").length > doneBeforeHistory, 30_000, "history turn done");
    check("Worker 内真实模型回合落盘（早期事实 amber-falcon-42）", histPrompt.body?.ok === true, `promptOk=${histPrompt.body?.ok}`);

    const poolBeforeCrash = (await api(port, token, "/api/supervisor/workers")).body.workers;
    poolBeforeCrash.forEach((w) => seenWorkerPids.add(w.pid));
    const oldPidA = poolBeforeCrash.find((w) => w.sessionId === sidA).pid;
    const oldPidB = poolBeforeCrash.find((w) => w.sessionId === sidB).pid;

    killPidTree(oldPidA);
    await waitFor(() => !isPidAlive(oldPidA), 8000, "old worker A pid dead");
    const afterCrashPool = await waitFor(async () => {
      const list = (await api(port, token, "/api/supervisor/workers")).body.workers;
      return !list.some((w) => w.pid === oldPidA) ? list : null;
    }, 8000, "old worker A removed from pool / proxy map");
    const healthAfterCrash = await api(port, token, "/api/health");
    const stBAfterCrash = await api(port, token, `/api/runtime/${sidB}/state`);
    check("崩溃隔离：taskkill 会话 A Worker 后后端健康、会话 B 与 B Worker 不受影响、后端 hub.sessions 不含旧 A pid",
      healthAfterCrash.status === 200 && stBAfterCrash.body?.ok === true && isPidAlive(oldPidB)
      && !afterCrashPool.some((w) => w.pid === oldPidA));

    const revivedA = await api(port, token, `/api/runtime/${sidA}/state`);
    const revivedPool = (await api(port, token, "/api/supervisor/workers")).body.workers;
    const newWA = revivedPool.find((w) => w.sessionId === sidA);
    if (newWA) seenWorkerPids.add(newWA.pid);
    const msgsA = await api(port, token, `/api/sessions/${sidA}/messages`);
    check("崩溃后重试自动拉起新 pid 并从 JSONL 恢复持久化历史",
      revivedA.body?.ok === true && Boolean(newWA && newWA.pid !== oldPidA) && JSON.stringify(msgsA.body).includes("amber-falcon-42"),
      `oldPid=${oldPidA} newPid=${newWA?.pid} reviveOk=${revivedA.body?.ok} msgsStatus=${msgsA.status} contains=${JSON.stringify(msgsA.body).includes("amber-falcon-42")}`);

    // ── 会话删除终止对应 Worker 子进程（无孤儿）──
    const delB = await api(port, token, `/api/sessions/${sidB}`, "DELETE");
    await waitFor(() => !isPidAlive(oldPidB), 10_000, "deleted session B worker pid dead");
    const poolAfterDelB = (await api(port, token, "/api/supervisor/workers")).body.workers;
    check("删除会话 B 后对应 Worker 子进程已退出且不在池列表", delB.status === 200 && !poolAfterDelB.some((w) => w.sessionId === sidB),
      `delStatus=${delB.status}`);

    clientA.ws.close();
    clientB.ws.close();

    // ── 后端重启 + 短空闲超时回收 + 唤醒新 pid + 会话删除清理 ──
    killPidTree(backend.pid);
    await backend.exited;
    const idlePort = freePort();
    backend = startBackend(idlePort, { MAXMA_WORKER_IDLE_TIMEOUT_MS: "5000" });
    await waitFor(async () => (await api(idlePort, "", "/api/health").catch(() => ({ status: 0 }))).status === 200, 40_000, "backend restart health");
    token = (await api(idlePort, "", "/api/auth/token")).body.token;

    await api(idlePort, token, `/api/runtime/${sidA}/state`);
    const poolIdleStart = (await api(idlePort, token, "/api/supervisor/workers")).body.workers;
    const idlePidA = poolIdleStart.find((w) => w.sessionId === sidA)?.pid;
    if (idlePidA) seenWorkerPids.add(idlePidA);
    check("后端重启后进程模式从磁盘恢复并拉起新 Worker pid", Boolean(idlePidA && isPidAlive(idlePidA)), `idlePidA=${idlePidA}`);

    const reapedPool = await waitFor(async () => {
      const list = (await api(idlePort, token, "/api/supervisor/workers")).body.workers;
      return !list.some((w) => w.sessionId === sidA) ? list : null;
    }, 20_000, "idle worker recycled within timeout");
    check("短空闲超时（5s）自动回收空闲 Worker 且退出进程", !idlePidA || (!isPidAlive(idlePidA) && reapedPool !== null),
      `idlePidA=${idlePidA} alive=${isPidAlive(idlePidA)}`);

    const wakeA = await api(idlePort, token, `/api/runtime/${sidA}/state`);
    const poolAfterWake = (await api(idlePort, token, "/api/supervisor/workers")).body.workers;
    const wakeWA = poolAfterWake.find((w) => w.sessionId === sidA);
    if (wakeWA) seenWorkerPids.add(wakeWA.pid);
    check("空闲回收后下次调用自动唤醒新 pid 并延续会话", wakeA.body?.ok === true && wakeWA && wakeWA.pid !== idlePidA, `wakePid=${wakeWA?.pid}`);

    const finalWids = (await api(idlePort, token, "/api/supervisor/workers")).body.workers.map((w) => w.pid);
    await api(idlePort, token, `/api/sessions/${sidA}`, "DELETE");
    await waitFor(() => wakeWA && !isPidAlive(wakeWA.pid), 10_000, "final deleted worker exited");
    check("会话删除联动 Worker 终止且后端仍健康", finalWids.includes(wakeWA?.pid) && (await api(idlePort, token, "/api/health")).status === 200);
  } catch (err) {
    const tail = backend?.stderrTail?.slice(-15).join("") ?? "";
    check("脚本执行无未捕获异常", false, (err instanceof Error ? err.stack || err.message : String(err)) + `\n[backend stderr tail]\n${tail.slice(-3000)}`);
  } finally {
    if (backend) killPidTree(backend.pid);
    try { stub?.server?.stop(true); } catch { /* ignore */ }
    await sleep(2500);
    // 父进程失联看门狗兜底校验：所有曾出现的 Worker pid 全部不存活
    const survivors = [...seenWorkerPids].filter((pid) => isPidAlive(pid));
    check("全部 Worker 子进程退出、无孤儿进程", survivors.length === 0, `seen=${seenWorkerPids.size} survivors=${survivors.join(",")}`);
    try { fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); } catch (err) {
      console.warn(`临时目录清理告警（不影响进程验证结论）：${String(err)}`);
    }
  }

  const summary = {
    ok: results.every((r) => r.ok),
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  };
  fs.mkdirSync(path.join(ROOT, "artifacts"), { recursive: true });
  const outPath = path.join(ROOT, "artifacts", "r19-session-worker-report.json");
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log(`\nR19 进程隔离验收：${summary.passed} pass / ${summary.failed} fail → ${outPath}`);
}

await main();
