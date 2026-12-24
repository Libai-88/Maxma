import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { SessionWorkerProxyBridge } from "../src/services/session-worker-proxy";
import type { SessionWorkerRunnerLike } from "../src/services/session-worker-runner";
import { registerSessionRead } from "../src/routes/sessions/register-session-read";
import type { SessionsRouteCtx } from "../src/routes/sessions/context";

const SID = "0123456789abcdef0123456789abcdef";
let dir = "";
let savedDataDir: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "maxma-proxy-list-"));
  savedDataDir = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = dir;
});

afterEach(() => {
  if (savedDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = savedDataDir;
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test("进程模式代理句柄挂载 hub.sessions 后 GET /api/sessions 与详情返回 200 且字段来自镜像", async () => {
  const sessions = new Map();
  const runner: SessionWorkerRunnerLike = {
    ensureWorker: async (sessionId) => ({ sessionId, pid: 4321, status: "ready", startedAt: 1, lastActiveAt: 1, restartCount: 0 }),
    callRpc: async () => ({ ok: true, result: {} }),
    stopWorker: async () => {},
    listWorkers: () => [],
  };
  const bridge = new SessionWorkerProxyBridge({ sessions, runner, cwdForSession: () => dir });
  bridge.handleMirror(SID, {
    isStreaming: false, isBashRunning: false, isIdle: true, pendingApprovals: 0, pendingExtensionUi: 0, currentGuard: false,
    messageCount: 14, sessionName: "远程进程会话标题", preview: "首条用户消息预览内容",
  }, { pid: 4321, status: "ready" });
  expect(sessions.get(SID)).toBeTruthy();

  const app = new Hono();
  const ctx = {
    app,
    deps: { hub: { sessions }, store: {} },
    createSessionViaKernel: async () => ({ ok: false, error: "not used" }),
  } as unknown as SessionsRouteCtx;
  registerSessionRead(ctx);

  const listRes = await app.request("/api/sessions");
  expect(listRes.status).toBe(200);
  const listBody = await listRes.json() as { sessions: Array<Record<string, unknown>> };
  const row = listBody.sessions.find((s) => s.session_id === SID);
  expect(row).toMatchObject({ message_count: 14, name: "远程进程会话标题", preview: "首条用户消息预览内容" });

  const detailRes = await app.request(`/api/sessions/${SID}`);
  expect(detailRes.status).toBe(200);
  expect((await detailRes.json() as Record<string, unknown>).message_count).toBe(14);
});
