import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import type { PiSessionRecord } from "../../bun-sidecar/src/kernel/bridge-pi";
import { deckCommandBroker } from "../../bun-sidecar/src/tools/deck-broker";
import { handleChatMessage } from "../src/routes/chat/client-messages";
import type { ChatWsHub, WsData } from "../src/routes/chat-ws";
import { SessionRuntimeRegistry } from "../src/services/session-runtime";
import { SessionWorkerProxyBridge, forwardBrokerResultToWorker, isWorkerSessionProxy, setActiveWorkerProxyBridge } from "../src/services/session-worker-proxy";
import type { SessionWorkerRunnerLike, SessionWorkerInfo, WorkerCallResult } from "../src/services/session-worker-runner";

const sidA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const sidB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

let savedMode: string | undefined;

beforeEach(() => {
  savedMode = process.env.MAXMA_SESSION_WORKER_MODE;
  process.env.MAXMA_SESSION_WORKER_MODE = "process";
});

afterEach(() => {
  setActiveWorkerProxyBridge(null);
  if (savedMode === undefined) delete process.env.MAXMA_SESSION_WORKER_MODE;
  else process.env.MAXMA_SESSION_WORKER_MODE = savedMode;
});

function stubRunner(overrides: Partial<SessionWorkerRunnerLike> & { workers?: SessionWorkerInfo[] } = {}) {
  const calls: Array<{ sid: string; method: string; params: Record<string, unknown> }> = [];
  const runner: SessionWorkerRunnerLike & { workers: SessionWorkerInfo[] } = {
    workers: overrides.workers ?? [],
    async ensureWorker(sessionId) {
      return { sessionId, pid: 12345, status: "ready", startedAt: 1, lastActiveAt: 1, restartCount: 0 };
    },
    async callRpc(sid, method, params): Promise<WorkerCallResult> {
      calls.push({ sid, method, params });
      if (method === "get_session_state") return { ok: true, result: { is_streaming: false, is_idle: true, model: { id: "m-proxy" } } };
      return { ok: true, result: { echoed: method } };
    },
    async stopWorker() {},
    listWorkers() { return this.workers; },
    ...overrides,
  };
  return { runner, calls };
}

test("proxy handle mirrors streaming/approval state and marks non-ready (not deleted) on worker exit", () => {
  const sessions = new Map<string, PiSessionRecord>();
  const info: SessionWorkerInfo = { sessionId: sidA, pid: 5001, status: "ready", startedAt: 1, lastActiveAt: 1, restartCount: 0 };
  const { runner } = stubRunner({ workers: [info], getMirror: () => ({}) });
  const bridge = new SessionWorkerProxyBridge({ sessions, runner });
  bridge.installProxy(sidA);
  bridge.handleMirror(sidA, { isStreaming: false, isBashRunning: false, pendingApprovals: 1, pendingExtensionUi: 0, currentGuard: false, model: "m1" }, info);

  expect(sessions.has(sidA)).toBe(true);
  expect(isWorkerSessionProxy(sessions.get(sidA))).toBe(true);
  const registry = new SessionRuntimeRegistry(sessions);
  expect(registry.getSnapshot(sidA)?.status).toBe("waiting_user");
  bridge.handleMirror(sidA, { isStreaming: true, pendingApprovals: 0, currentGuard: true }, info);
  expect(registry.getSnapshot(sidA)?.status).toBe("busy");

  // 过期旧 pid 退出事件不能误删新 pid 代理
  bridge.handleMirror(sidA, { isStreaming: false, pendingApprovals: 0, currentGuard: false }, { ...info, pid: 5002, status: "ready" });
  bridge.handleWorkerExit(sidA, 5001, "old worker exited");
  expect(sessions.has(sidA)).toBe(true);
  bridge.handleWorkerExit(sidA, 5002, "current worker exited");
  expect(sessions.has(sidA)).toBe(true);
  expect(sessions.get(sidA)?.session.isStreaming).toBe(false);
  expect(sessions.get(sidA)?.currentGuard).toBeNull();
  expect(registry.getSnapshot(sidA)?.status).not.toBe("busy");
});

test("ensureSession loads session inside worker and installProxy tracks its cwd", async () => {
  const sessions = new Map<string, PiSessionRecord>();
  const info: SessionWorkerInfo = { sessionId: sidA, pid: 6001, status: "ready", startedAt: 1, lastActiveAt: 1, restartCount: 0 };
  const { runner } = stubRunner({ workers: [info] });
  const bridge = new SessionWorkerProxyBridge({ sessions, runner, cwdForSession: () => process.cwd() });
  const ensured = await bridge.ensureSession(sidA);
  expect(ensured).toEqual({ ok: true });
  expect(isWorkerSessionProxy(sessions.get(sidA))).toBe(true);
  expect(sessions.get(sidA)?.session.model?.id).toBe("m-proxy");
});

test("WS deck_agent_result in process mode routes to ws socket session worker, never cross-session local broker", async () => {
  const sessions = new Map<string, PiSessionRecord>();
  const workers: SessionWorkerInfo[] = [
    { sessionId: sidA, pid: 7001, status: "busy", startedAt: 1, lastActiveAt: 1, restartCount: 0 },
    { sessionId: sidB, pid: 7002, status: "busy", startedAt: 1, lastActiveAt: 1, restartCount: 0 },
  ];
  const { runner, calls } = stubRunner({ workers });
  const bridge = new SessionWorkerProxyBridge({ sessions, runner });
  setActiveWorkerProxyBridge(bridge);

  const hub = { sessions, callRpc: async () => ({ ok: true }), broadcast: () => {} } as unknown as ChatWsHub;
  const wsA = { data: { sessionId: sidA }, send: () => {} } as unknown as ServerWebSocket<WsData>;
  // 攻击/串台尝试：从 A 的 WS 发回执，payload 塞 session_id: sidB
  handleChatMessage(hub, wsA, JSON.stringify({ type: "deck_agent_result", payload: { request_id: "req-from-B", session_id: sidB, result: { forged: true } } }));
  expect(calls).toHaveLength(1);
  expect(calls[0]?.sid).toBe(sidA);
  expect(calls[0]?.method).toBe("worker_deck_result");
  expect(deckCommandBroker.size).toBe(0);

  // 普通进程模式下直接函数调用同样只认显式 sessionId 且仅限活跃 worker
  expect(forwardBrokerResultToWorker("not-a-worker", "deck", { request_id: "x" })).toBe(false);

  process.env.MAXMA_SESSION_WORKER_MODE = "inprocess";
  expect(forwardBrokerResultToWorker(sidA, "deck", { request_id: "x" })).toBe(false);
});
