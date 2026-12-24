import { Hono } from "hono";
import type { Context } from "hono";

import { requestIsLoopback } from "../middleware/loopback";
import { locatePersistedSession } from "../services/agent-workspace";
import { getObject, listObjectLinks, readThroughObject, readThroughObjects } from "../../../bun-sidecar/src/store/object-store";
import { getAgentRun, listAgentRuns } from "../../../bun-sidecar/src/store/run-store";
import { getDisabledContributionSets } from "../../../bun-sidecar/src/plugins/plugin-registry";
import { sessionHasPersistedArtifacts } from "./docs";

function withPluginAvailability<T extends object>(object: T): T & { availability?: string; pluginDisabled?: boolean } {
  const type = String((object as { type?: unknown }).type ?? "");
  if (type && getDisabledContributionSets().objectTypes.includes(type)) {
    return { ...object, availability: "unavailable", pluginDisabled: true };
  }
  return object;
}

function errorResponse(c: Context, status: 400 | 403 | 404, code: string, message: string) {
  return c.json({ error: { code, message } }, status);
}

function sessionOf(c: Context): string {
  return (c.req.query("session_id") ?? "").trim();
}

function limitOf(c: Context): number {
  const value = Number(c.req.query("limit") ?? 20);
  return Number.isFinite(value) ? Math.min(50, Math.max(1, Math.floor(value))) : 20;
}

export interface ObjectRouteOptions {
  hasLiveSession?: (sessionId: string) => boolean;
}

export function createObjectRoutes(options: ObjectRouteOptions = {}): Hono {
  const app = new Hono();
  const sessionExists = (sessionId: string) => options.hasLiveSession?.(sessionId) || locatePersistedSession(sessionId) || sessionHasPersistedArtifacts(sessionId);
  const guard = async (c: Context, next: () => Promise<void>) => {
    if (!requestIsLoopback(c)) return errorResponse(c, 403, "LOOPBACK_ONLY", "对象接口仅允许本机访问");
    const sessionId = sessionOf(c);
    if (!sessionId) return errorResponse(c, 400, "SESSION_REQUIRED", "缺少 session_id");
    if (!sessionExists(sessionId)) return errorResponse(c, 404, "SESSION_NOT_FOUND", "会话不存在或已删除");
    c.header("Cache-Control", "no-store");
    await next();
  };

  app.use("/api/objects", guard);
  app.use("/api/objects/*", guard);
  app.use("/api/runs", guard);
  app.use("/api/runs/*", guard);

  app.get("/api/objects", (c) => {
    const sessionId = sessionOf(c);
    const kind = (c.req.query("kind") ?? "").trim();
    const objects = readThroughObjects(sessionId, { ...(kind ? { kind } : {}), limit: limitOf(c) });
    return c.json({ session_id: sessionId, objects: objects.map((object) => withPluginAvailability(object)) });
  });

  app.get("/api/objects/:id/links", (c) => {
    const sessionId = sessionOf(c);
    const object = readThroughObject(sessionId, c.req.param("id"));
    if (!object || object.sessionId !== sessionId) return errorResponse(c, 404, "OBJECT_NOT_FOUND", "对象不存在或不属于当前会话");
    return c.json({ session_id: sessionId, object_id: object.id, links: listObjectLinks(object.id, sessionId, limitOf(c)) });
  });

  app.get("/api/objects/:id", (c) => {
    const sessionId = sessionOf(c);
    const object = readThroughObject(sessionId, c.req.param("id"));
    if (!object || object.sessionId !== sessionId) return errorResponse(c, 404, "OBJECT_NOT_FOUND", "对象不存在或不属于当前会话");
    return c.json({ session_id: sessionId, object: withPluginAvailability(object) });
  });

  app.get("/api/runs", (c) => {
    const sessionId = sessionOf(c);
    return c.json({ session_id: sessionId, runs: listAgentRuns(sessionId, limitOf(c)) });
  });

  app.get("/api/runs/:runId", (c) => {
    const sessionId = sessionOf(c);
    const run = getAgentRun(c.req.param("runId"));
    if (!run || run.sessionId !== sessionId) return errorResponse(c, 404, "RUN_NOT_FOUND", "运行记录不存在或不属于当前会话");
    return c.json({ session_id: sessionId, run });
  });

  return app;
}
