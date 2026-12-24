import { Hono } from "hono";
import type { Context } from "hono";
import { randomUUID } from "node:crypto";
import { requestIsLoopback } from "../middleware/loopback";
import { locatePersistedSession } from "../services/agent-workspace";
import { cleanupSessionData } from "../services/session-cleanup";
import { normalizeSessionId } from "../../../bun-sidecar/src/kernel/session-catalog";
import { graphEnabled } from "../../../bun-sidecar/src/runtime/graph-mode";
import { getObject } from "../../../bun-sidecar/src/store/object-store";
import { materialResearchTool } from "../../../bun-sidecar/src/tools/material-research";

function errorResponse(c: Context, status: 400 | 403 | 404 | 500, code: string, message: string) {
  return c.json({ error: { code, message } }, status);
}

export interface ResearchRouteOptions {
  hasLiveSession?: (sessionId: string) => boolean;
}

type ResearchEnv = { Variables: { researchSessionId: string } };

export function createResearchRoutes(options: ResearchRouteOptions = {}) {
  const app = new Hono<ResearchEnv>();
  const sessionExists = (id: string) => Boolean(options.hasLiveSession?.(id) || locatePersistedSession(id));
  const guard = async (c: Context<ResearchEnv>, next: () => Promise<void>) => {
    if (!requestIsLoopback(c)) return errorResponse(c, 403, "LOOPBACK_ONLY", "研究接口仅允许本机访问");
    const requestedId = (c.req.query("session_id") ?? "").trim();
    if (!requestedId) return errorResponse(c, 400, "SESSION_REQUIRED", "缺少 session_id");
    const sessionId = normalizeSessionId(requestedId) ?? requestedId;
    if (!sessionExists(sessionId)) return errorResponse(c, 404, "SESSION_NOT_FOUND", "会话不存在或已删除");
    c.set("researchSessionId", sessionId);
    c.header("Cache-Control", "no-store");
    await next();
  };
  app.use("/api/research", guard);
  app.use("/api/research/*", guard);
  app.get("/api/research/:researchId", (c) => {
    const sessionId = c.get("researchSessionId");
    const object = graphEnabled() ? getObject(c.req.param("researchId")) : null;
    const notFound = () => errorResponse(c, 404, "RESEARCH_NOT_FOUND", "研究记录不存在或不属于当前会话");
    if (!object || object.sessionId !== sessionId || object.type !== "research") return notFound();
    const { runId, status, findings, sourceRefs, materialIds, newMaterialIds } = object.metadata;
    if (typeof runId !== "string" ||
        (status !== "reused" && status !== "researched" && status !== "partial" && status !== "failed") ||
        !Array.isArray(findings) || !Array.isArray(sourceRefs) ||
        !Array.isArray(materialIds) || !Array.isArray(newMaterialIds)) return notFound();
    return c.json({ session_id: sessionId, research: {
      researchId: object.id, runId, status, findings, sourceRefs, materialIds, newMaterialIds,
    } });
  });
  app.post("/api/research", async (c) => {
    let body: unknown;
    try { body = await c.req.json(); } catch { return errorResponse(c, 400, "RESEARCH_INVALID", "请求 JSON 无效"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return errorResponse(c, 400, "RESEARCH_INVALID", "请求内容无效");
    const input = body as Record<string, unknown>;
    const sessionId = c.get("researchSessionId");
    if (!sessionExists(sessionId)) return errorResponse(c, 404, "SESSION_NOT_FOUND", "会话不存在或已删除");
    const result = await materialResearchTool({ sessionId }).execute(`http:${randomUUID()}`, input);
    if (!sessionExists(sessionId)) {
      // Network research can finish after the DELETE route has already cleaned this session.
      for (const error of cleanupSessionData(sessionId).errors) console.warn(`[session-cleanup] ${sessionId.slice(0, 8)} ${error}`);
      return errorResponse(c, 404, "SESSION_NOT_FOUND", "会话不存在或已删除");
    }
    const parsed = JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;
    return c.json({ ...parsed, receipt: result.details ?? null });
  });
  return app;
}
