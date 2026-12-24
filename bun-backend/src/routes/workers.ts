import { Hono } from "hono";

import { requestIsLoopback } from "../middleware/loopback";
import { getExistingSessionWorkerRunner, sessionWorkerMode } from "../services/session-worker-runner";

export function createSessionWorkerRoutes(): Hono {
  const app = new Hono();

  app.get("/api/supervisor/workers", (c) => {
    if (!requestIsLoopback(c)) return c.json({ detail: "仅允许本机访问", error: { code: "LOOPBACK_ONLY" } }, 403);
    const runner = getExistingSessionWorkerRunner();
    const workers = runner?.listWorkers() ?? [];
    return c.json({ ok: true, mode: sessionWorkerMode(), workers, activeCount: workers.length });
  });

  app.post("/api/supervisor/workers/restart", async (c) => {
    if (!requestIsLoopback(c)) return c.json({ detail: "仅允许本机访问", error: { code: "LOOPBACK_ONLY" } }, 403);
    const runner = getExistingSessionWorkerRunner();
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const sessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
    if (!runner) {
      if (sessionWorkerMode() !== "process") {
        return c.json({ ok: false, detail: "当前为 inprocess 模式，无独立 Worker 子进程", error: { code: "WORKER_PROCESS_MODE_OFF" } }, 409);
      }
      if (!sessionId) return c.json({ ok: true, mode: sessionWorkerMode(), workers: [] });
      return c.json({ ok: false, detail: `会话 Worker 尚未运行：${sessionId}`, error: { code: "WORKER_NOT_RUNNING" } }, 404);
    }
    try {
      if (sessionId) await runner.restartWorker(sessionId, "supervisor-restart-session");
      else await runner.stopAllWorkers("supervisor-restart-pool");
      return c.json({ ok: true, mode: sessionWorkerMode(), workers: runner.listWorkers() });
    } catch (err) {
      return c.json({ ok: false, detail: err instanceof Error ? err.message : String(err), error: { code: "WORKER_RESTART_FAILED", message: err instanceof Error ? err.message : String(err) } }, 500);
    }
  });

  return app;
}
