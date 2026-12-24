import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PiSessionRecord } from "../../bun-sidecar/src/kernel/bridge-pi";
import { closeAgentStoreDbs } from "../../bun-sidecar/src/store/agent-store";
import { saveDocument } from "../../bun-sidecar/src/store/doc-store";
import { deckCommandBroker } from "../../bun-sidecar/src/tools/deck-broker";
import { canvasCommandBroker } from "../../bun-sidecar/src/tools/canvas-broker";
import {
  deleteTaskBriefState,
  deleteTurnState,
  getTaskBriefState,
  getTurnState,
  setTaskBriefState,
  setTurnState,
} from "../src/routes/chat/turn-state";
import { SessionRuntimeRegistry } from "../src/services/session-runtime";
import {
  RuntimeCommandEntry,
  runtimeReceiptHttpStatus,
  type RuntimeEntryDeps,
  type RuntimePromptOptions,
} from "../src/services/runtime-entry";
import { createRuntimeRoutes } from "../src/routes/runtime";
import type { KernelRpcResult } from "../src/routes/chat-ws";

const sid = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const envBackup = new Map<string, string | undefined>();
let dir = "";
let registry: SessionRuntimeRegistry;
let sessions: Map<string, PiSessionRecord>;

function fakeRecord(overrides: Record<string, unknown> = {}): PiSessionRecord {
  return {
    cwd: dir,
    session: { isStreaming: false, isBashRunning: false, model: null, modelRuntime: {} },
    currentGuard: null,
    approvalGate: { pendingCount: () => 0 },
    extensionUi: { pendingCount: () => 0 },
    ...overrides,
  } as unknown as PiSessionRecord;
}

function seedTurn(overrides: Record<string, unknown> = {}): string {
  const turnId = "turn-r17-1";
  setTurnState(sid, {
    turnId,
    userMessage: "原始请求",
    clientMsgId: "client-msg-1",
    modelName: "",
    providerId: "",
    maxTokens: 1000,
    startedAt: performance.now(),
    approvalCount: 0,
    approvalSignatures: new Map(),
    priceStatus: "unknown",
    cacheStatus: "unknown",
    modelUsageRequests: [],
    requestCount: 0,
    finalAnswer: "",
    memoryActivity: [],
    cancelled: false,
    ...overrides,
  } as unknown as Parameters<typeof setTurnState>[1]);
  return turnId;
}

function makeEntry(overrides: Partial<RuntimeEntryDeps> = {}, callLog: Array<{ method: string; params: Record<string, unknown> }> = []) {
  const events: Array<{ sessionId: string; event: { type: string; payload?: unknown } }> = [];
  const rpcResults: Record<string, KernelRpcResult> = {};
  const deps: RuntimeEntryDeps = {
    sessions,
    runtimeRegistry: registry,
    isSurfaceEnabled: () => true,
    callRpc: async (method, params) => {
      callLog.push({ method, params });
      const next = rpcResults[method];
      if (next) return next;
      if (method === "get_session_state") return { ok: true, result: { model: "test-model", thinking_level: "medium", is_idle: true } };
      return { ok: true, result: { accepted: true, method } };
    },
    broadcast: (sessionId, event) => { events.push({ sessionId, event }); },
    ...overrides,
  };
  return { entry: new RuntimeCommandEntry(deps), events, rpcResults };
}

const loopback = { server: { requestIP: () => ({ address: "127.0.0.1" }) } };

beforeEach(() => {
  for (const key of ["MAXMA_DATA_DIR", "MAXMA_AGENT_STORE_DB", "MAXMA_DOC_STORE", "MAXMA_RUNTIME_V2", "MAXMA_OBJECT_GRAPH"]) {
    envBackup.set(key, process.env[key]);
  }
  dir = mkdtempSync(join(tmpdir(), "maxma-r17-entry-"));
  process.env.MAXMA_DATA_DIR = dir;
  process.env.MAXMA_AGENT_STORE_DB = join(dir, "agent-store.db");
  process.env.MAXMA_DOC_STORE = "on";
  process.env.MAXMA_RUNTIME_V2 = "on";
  process.env.MAXMA_OBJECT_GRAPH = "on";
  sessions = new Map();
  registry = new SessionRuntimeRegistry(sessions);
});

afterEach(() => {
  deleteTaskBriefState(sid);
  deleteTurnState(sid);
  deckCommandBroker.cancelSession(sid);
  canvasCommandBroker.cancelSession(sid);
  closeAgentStoreDbs();
  for (const [key, value] of envBackup) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  envBackup.clear();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test("prompt 经统一入口透传参数并返回统一回执，空消息与重复 clientMsgId 不触发 RPC", async () => {
  const log: Array<{ method: string; params: Record<string, unknown> }> = [];
  sessions.set(sid, fakeRecord());
  const appliedModels: RuntimePromptOptions[] = [];
  const { entry } = makeEntry({
    applyPromptModel: async (_r, options) => { appliedModels.push(options); return { ok: true }; },
  }, log);
  const receipt = await entry.execute({
    kind: "prompt", sessionId: sid, message: "做一份演示", turnId: "turn-9", clientMsgId: "cm-1",
    options: { images: ["/tmp/a.png"], thinking_level: "high", provider_id: "p1", model_name: "m1" },
  });
  expect(receipt.ok).toBe(true);
  expect(receipt.kind).toBe("prompt");
  expect(receipt.runId).toBe("turn-9");
  expect(typeof receipt.commandId).toBe("string");
  expect(typeof receipt.completedAt).toBe("number");
  expect(log[0]).toEqual({
    method: "prompt",
    params: { session_id: sid, message: "做一份演示", images: ["/tmp/a.png"], thinking_level: "high", provider_id: "p1", model_name: "m1" },
  });

  const seenIds = new Map<string, string[]>([[sid, ["cm-1"]]]);
  const dup = new RuntimeCommandEntry({
    sessions,
    seenClientMsgIds: seenIds,
    callRpc: async () => { throw new Error("不应重复调用 RPC"); },
    broadcast: () => {},
  });
  const dupReceipt = await dup.execute({ kind: "prompt", sessionId: sid, message: "做一份演示", clientMsgId: "cm-1" });
  expect(dupReceipt).toMatchObject({ ok: true, duplicate: true });

  const empty = await entry.execute({ kind: "prompt", sessionId: sid, message: "   " });
  expect(empty.ok).toBe(false);
  expect(empty.error).toMatchObject({ code: "INVALID_INPUT", retryable: false });
  expect(log).toHaveLength(1);
  expect(appliedModels).toEqual([{ images: ["/tmp/a.png"], thinking_level: "high", provider_id: "p1", model_name: "m1" }]);
});

test("非预注册入口 prompt 自动登记回合状态并做 BUSY 互斥，失败时回收自建回合状态", async () => {
  const log: Array<{ method: string; params: Record<string, unknown> }> = [];
  const { entry, rpcResults } = makeEntry({}, log);
  const r1 = await entry.execute({ kind: "prompt", sessionId: sid, message: "第一轮" });
  expect(r1.ok).toBe(true);
  expect(getTurnState(sid)?.turnId).toBe(r1.runId);

  const busy = await entry.execute({ kind: "prompt", sessionId: sid, message: "并发第二轮" });
  expect(busy).toMatchObject({ ok: false, error: { code: "BUSY" } });
  expect(runtimeReceiptHttpStatus(busy.error?.code)).toBe(409);
  expect(log).toHaveLength(1);

  deleteTurnState(sid);
  rpcResults.prompt = { ok: false, error: "bad model" };
  const failed = await entry.execute({ kind: "prompt", sessionId: sid, message: "会失败的轮" });
  expect(failed).toMatchObject({ ok: false, error: { code: "PROMPT_FAILED" } });
  expect(getTurnState(sid)).toBeUndefined();
});

test("prompt RPC 失败映射 PROMPT_FAILED 与 HTTP 500，事件回放记录 runtime_command", async () => {
  sessions.set(sid, fakeRecord());
  const { entry, rpcResults } = makeEntry();
  rpcResults.prompt = { ok: false, error: "sidecar busy" };
  const receipt = await entry.execute({ kind: "prompt", sessionId: sid, message: "hi" });
  expect(receipt.ok).toBe(false);
  expect(receipt.error).toEqual({ code: "PROMPT_FAILED", message: "sidecar busy", retryable: true });
  expect(runtimeReceiptHttpStatus(receipt.error?.code)).toBe(500);
  const replay = registry.getEvents(sid, 0);
  expect(replay?.events.map((e) => e.type)).toEqual(["runtime_command"]);
  expect(replay?.events[0]?.runId).toBe(receipt.runId);
});

test("steer / follow_up 经统一入口分发，非运行态返回 NOT_RUNNING(409) 且不广播", async () => {
  const { entry, events, rpcResults } = makeEntry();
  const idle = await entry.execute({ kind: "steer", sessionId: sid, message: "换个方向" });
  expect(idle).toMatchObject({ ok: false, error: { code: "NOT_RUNNING" } });
  expect(runtimeReceiptHttpStatus(idle.error?.code)).toBe(409);
  expect(events).toHaveLength(0);

  sessions.set(sid, fakeRecord({ currentGuard: { done: false } }));
  seedTurn();
  const steered = await entry.execute({ kind: "steer", sessionId: sid, message: "  改为对比表格  " });
  expect(steered.ok).toBe(true);
  expect(steered.runId).toBe("turn-r17-1");
  expect(events[0]?.event).toEqual({ type: "collaboration_update", payload: { status: "queued", mode: "steer", message: "改为对比表格" } });

  const followed = await entry.execute({ kind: "follow_up", sessionId: sid, message: "稍后补充预算" });
  expect(followed.ok).toBe(true);
  expect(events[1]?.event).toEqual({ type: "collaboration_update", payload: { status: "queued", mode: "follow_up", message: "稍后补充预算" } });

  const followedByMode = await entry.execute({ kind: "steer", mode: "follow_up", sessionId: sid, message: "排队后续任务" });
  expect(followedByMode.ok).toBe(true);
  expect(events[2]?.event).toEqual({ type: "collaboration_update", payload: { status: "queued", mode: "follow_up", message: "排队后续任务" } });

  rpcResults.steer = { ok: false, error: "engine rejected" };
  const failed = await entry.execute({ kind: "steer", sessionId: sid, message: "再试" });
  expect(failed).toMatchObject({ ok: false, error: { code: "STEER_FAILED", message: "engine rejected" } });
  expect(events[3]?.event).toMatchObject({ type: "collaboration_update", payload: { status: "error", mode: "steer" } });
});

test("cancel：任务简报澄清阶段只发合成 done(cancelled)，不调用 cancel RPC", async () => {
  setTaskBriefState(sid, {
    turnId: "brief-turn-1", originalRequest: "原请求", answers: [], model: {}, runtime: {},
    result: { status: "clarify", questions: [] }, busy: false, rounds: 0, promptOptions: {},
  } as unknown as Parameters<typeof setTaskBriefState>[1]);
  const emitted: Array<{ type: string; payload?: Record<string, unknown> }> = [];
  const log: Array<{ method: string }> = [];
  const { entry } = makeEntry({
    emitKernelEvent: (_sid, ev) => { emitted.push(ev); },
    callRpc: async (method) => { log.push({ method }); return { ok: true, result: {} }; },
  });
  const receipt = await entry.execute({ kind: "cancel", sessionId: sid });
  expect(receipt).toMatchObject({ ok: true, cancelled: true, runId: "brief-turn-1" });
  expect(getTaskBriefState(sid)).toBeUndefined();
  expect(emitted).toEqual([{ type: "done", payload: { turn_id: "brief-turn-1", cancelled: true } }]);
  expect(log).toHaveLength(0);
});

test("cancel：活动回合先补发本轮半句 answer 再发 RPC cancel，且不回查上一轮文本", async () => {
  const order: string[] = [];
  const sharedSeen = new Map<string, string[]>();
  sessions.set(sid, fakeRecord({ currentGuard: { done: false } }));
  seedTurn({ finalAnswer: "已经写出来的半句", clientMsgId: "cm-cancel-1" });
  const { entry } = makeEntry({
    seenClientMsgIds: sharedSeen,
    broadcast: (_sid, event) => { order.push(`broadcast:${event.type}`); },
    callRpc: async (method) => { order.push(`rpc:${method}`); return { ok: true, result: {} }; },
  });
  const receipt = await entry.execute({ kind: "cancel", sessionId: sid });
  expect(receipt).toMatchObject({ ok: true, cancelled: true, runId: "turn-r17-1" });
  expect(order).toEqual(["broadcast:answer", "rpc:cancel"]);
  expect(getTurnState(sid)?.cancelled).toBe(true);
  expect(sharedSeen.get(sid)).toEqual(["cm-cancel-1"]);

  // 无本轮 finalAnswer 时不补发上一轮残留答案
  seedTurn({ turnId: "turn-r17-2", finalAnswer: "" });
  order.length = 0;
  const second = await entry.execute({ kind: "cancel", sessionId: sid });
  expect(second.ok).toBe(true);
  expect(order).toEqual(["rpc:cancel"]);
});

test("session_state 合并引擎状态与 Runtime 快照，引擎失败返回 SESSION_NOT_FOUND", async () => {
  sessions.set(sid, fakeRecord());
  const { entry, rpcResults } = makeEntry();
  registry.recordEvent(sid, { type: "hello" });
  const receipt = await entry.execute({ kind: "session_state", sessionId: sid });
  expect(receipt.ok).toBe(true);
  expect(receipt.state).toMatchObject({ model: "test-model", thinking_level: "medium", runtimeStatus: "ready" });
  expect(receipt.state?.runtime).toMatchObject({ sessionId: sid, status: "ready", revision: 1 });
  expect(receipt.revision).toBe(1);

  rpcResults.get_session_state = { ok: false, error: "会话不存在" };
  const missing = await entry.execute({ kind: "session_state", sessionId: sid });
  expect(missing).toMatchObject({ ok: false, error: { code: "SESSION_NOT_FOUND" } });
  expect(runtimeReceiptHttpStatus(missing.error?.code)).toBe(404);
});

test("deck_command 与 canvas_command 经统一入口在真实面板回执通道上完成，并带 revision/runId", async () => {
  const frames: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const { entry } = makeEntry({
    sendEvent: (sessionId, event) => {
      frames.push(event);
      queueMicrotask(() => {
        const reqId = String(event.payload.request_id);
        if (event.type === "deck_command") {
          deckCommandBroker.resolve(sessionId, { request_id: reqId, result: { deckId: "deck-1", revision: 4, materialIds: ["mat-1"] } });
        } else if (event.type === "canvas_command") {
          canvasCommandBroker.resolve(sessionId, { request_id: reqId, result: { projectId: "p1", revision: 7 } });
        }
      });
    },
  });
  const deck = await entry.execute({ kind: "deck_command", sessionId: sid, action: "apply", args: { operations: [{ op: "set_title" }] } });
  expect(deck).toMatchObject({ ok: true, kind: "deck_command", changed: true, revision: 4 });
  expect(deck.materialIds).toContain("mat-1");
  expect(deck.runId).toBeTruthy();

  const canvas = await entry.execute({ kind: "surface_command", surface: "canvas", sessionId: sid, action: "read", args: {} });
  expect(canvas).toMatchObject({ ok: true, kind: "canvas_command", changed: false });
  expect(canvas.result).toMatchObject({ projectId: "p1", revision: 7 });
  expect(frames.map((f) => f.type)).toEqual(["deck_command", "canvas_command"]);
  expect(frames[0]?.payload.action).toBe("apply");
});

test("deck_command 面板不在线超时后走统一入口的 headless 回退并返回文档 revision", async () => {
  saveDocument({ sessionId: sid, kind: "deck", payload: { id: "d-headless", title: "无面板文稿", slides: [] } });
  const { entry } = makeEntry();
  const receipt = await entry.execute({ kind: "deck_command", sessionId: sid, action: "read", args: {}, timeoutMs: 500 });
  expect(receipt.ok).toBe(true);
  expect(typeof receipt.revision).toBe("number");
  expect(JSON.stringify(receipt.result)).toContain("无面板文稿");
}, 10_000);

test("surface_command 对非法 action 与停用插件在入口即拒绝，不发出面板帧", async () => {
  const frames: unknown[] = [];
  const { entry } = makeEntry({
    sendEvent: () => { frames.push(1); },
  });
  const badAction = await entry.execute({ kind: "canvas_command", sessionId: sid, action: "create", args: {} });
  expect(badAction).toMatchObject({ ok: false, error: { code: "INVALID_ACTION" } });
  expect(runtimeReceiptHttpStatus(badAction.error?.code)).toBe(400);

  const disabled = new RuntimeCommandEntry({
    sessions,
    callRpc: async () => ({ ok: true, result: {} }),
    broadcast: () => {},
    sendEvent: () => { frames.push(1); },
    isSurfaceEnabled: () => false,
  });
  const off = await disabled.execute({ kind: "deck_command", sessionId: sid, action: "read", args: {} });
  expect(off).toMatchObject({ ok: false, error: { code: "PLUGIN_DISABLED", retryable: false } });
  expect(runtimeReceiptHttpStatus(off.error?.code)).toBe(403);
  expect(frames).toHaveLength(0);
});

test("REST 统一入口：loopback 校验、kind 校验、sessionId 防跨会话覆盖与状态码映射", async () => {
  const callLog: Array<{ method: string; params: Record<string, unknown> }> = [];
  const { entry } = makeEntry({}, callLog);
  const app = createRuntimeRoutes({
    sessions, registry, entry,
    ensureLiveSession: async () => ({ ok: true }),
  });
  const url = `/api/runtime/${sid}/commands`;
  const post = (body: unknown, env = loopback) => app.request(url, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }, env);

  expect((await app.request(url, { method: "POST", body: JSON.stringify({ kind: "cancel" }) }, { server: { requestIP: () => ({ address: "10.0.0.5" }) } })).status).toBe(403);
  expect((await post(null)).status).toBe(400);
  expect((await post({ kind: "not-a-kind" })).status).toBe(400);

  const promptRes = await post({ kind: "prompt", sessionId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", message: "统一入口提问" });
  expect(promptRes.status).toBe(200);
  const promptBody = await promptRes.json() as Record<string, unknown>;
  expect(promptBody).toMatchObject({ ok: true, sessionId: sid, kind: "prompt", runId: expect.any(String) });
  expect(callLog[0]?.params.session_id).toBe(sid);

  const busySteer = await post({ kind: "steer", message: "转向" });
  expect(busySteer.status).toBe(409);
  expect(await busySteer.json()).toMatchObject({ ok: false, error: { code: "NOT_RUNNING" } });

  const stateRes = await app.request(`/api/runtime/${sid}/state`, {}, loopback);
  expect(stateRes.status).toBe(200);
  expect(await stateRes.json()).toMatchObject({ ok: true, kind: "session_state", state: { model: "test-model" } });

  process.env.MAXMA_RUNTIME_V2 = "off";
  expect((await post({ kind: "cancel" })).status).toBe(503);
  expect((await app.request(`/api/runtime/${sid}/state`, {}, loopback)).status).toBe(503);
});

test("WS 入站 steer 与 cancel 分支委托统一入口：行为与直接 execute 一致", async () => {
  const { handleChatMessage } = await import("../src/routes/chat/client-messages");
  const sent: string[] = [];
  const trace: string[] = [];
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  sessions.set(sid, fakeRecord({ currentGuard: { done: false } }));
  seedTurn({ finalAnswer: "WS 半句" });
  const hub = {
    sessions,
    seenClientMsgIds: new Map<string, string[]>(),
    broadcast: (_s: string, ev: { type: string; payload?: unknown }) => { trace.push(`broadcast:${ev.type}`); },
    callRpc: async (method: string, params: Record<string, unknown>) => { trace.push(`rpc:${method}`); rpcCalls.push({ method, params }); return { ok: true as const, result: {} }; },
  } as unknown as Parameters<typeof handleChatMessage>[0];
  const ws = { data: { sessionId: sid }, send: (raw: string) => sent.push(raw) } as unknown as Parameters<typeof handleChatMessage>[1];

  handleChatMessage(hub, ws, JSON.stringify({ type: "steer", payload: { message: "WS 转向" } }));
  handleChatMessage(hub, ws, JSON.stringify({ type: "cancel", payload: {} }));
  await new Promise((r) => setTimeout(r, 30));

  expect(rpcCalls.map((c) => c.method)).toEqual(["steer", "cancel"]);
  expect(rpcCalls[0]?.params).toEqual({ session_id: sid, message: "WS 转向" });
  expect(trace).toContain("broadcast:collaboration_update");
  expect(trace).toContain("broadcast:answer");
  expect(trace.indexOf("broadcast:answer")).toBeLessThan(trace.indexOf("rpc:cancel"));
  expect(trace.indexOf("rpc:steer")).toBeLessThan(trace.indexOf("broadcast:collaboration_update"));
  expect(sent).toHaveLength(0);

  // 无运行回合时 steer 仍保持旧 WS 静默语义
  deleteTurnState(sid);
  sessions.set(sid, fakeRecord());
  handleChatMessage(hub, ws, JSON.stringify({ type: "steer", payload: { message: "不该发送" } }));
  await new Promise((r) => setTimeout(r, 20));
  expect(rpcCalls).toHaveLength(2);
  expect(trace).toHaveLength(4);
});
