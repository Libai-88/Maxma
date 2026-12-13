/**
 * routes/model-auth.ts — M3：pi 原生模型 OAuth 登录面的 HTTP 门面。
 *
 * 登录流程本身完全在 sidecar 的 `ModelRuntime.login()` 里；本路由只做：
 *   - 参数校验（必须有活跃 session_id，因为 ModelRuntime 挂在 AgentSession 上）；
 *   - 把 RPC 结果转成 HTTP；
 *   - 登录过程中需要用户输入时，sidecar 走已有的 extension_ui_request/response
 *     对话框链路，前端无需第二套协议。
 */

import { Hono } from "hono";

import type { KernelRpcResult } from "./chat-ws";

type CallRpc = (method: string, params: Record<string, unknown>) => Promise<KernelRpcResult>;

function readSessionId(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function createModelAuthRoutes(opts: { callRpc: CallRpc }): Hono {
  const app = new Hono();

  const call = async (method: string, sessionId: string, params: Record<string, unknown> = {}) => {
    const result = await opts.callRpc(method, { session_id: sessionId, ...params });
    if (!result.ok) return { ok: false as const, status: 502, detail: result.error };
    return { ok: true as const, result: result.result };
  };

  app.get("/api/model-auth/providers", async (c) => {
    const sessionId = readSessionId(c.req.query("session_id"));
    if (!sessionId) return c.json({ detail: "session_id 不能为空" }, 409);
    const res = await call("model_auth_providers", sessionId);
    return res.ok ? c.json(res.result) : c.json({ detail: res.detail }, 502);
  });

  app.get("/api/model-auth/status", async (c) => {
    const sessionId = readSessionId(c.req.query("session_id"));
    if (!sessionId) return c.json({ detail: "session_id 不能为空" }, 409);
    const provider = c.req.query("provider");
    const res = await call("model_auth_status", sessionId, provider ? { provider } : {});
    return res.ok ? c.json(res.result) : c.json({ detail: res.detail }, 502);
  });

  app.post("/api/model-auth/login", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const sessionId = readSessionId(body.session_id);
    const provider = readSessionId(body.provider);
    if (!sessionId) return c.json({ detail: "session_id 不能为空" }, 409);
    if (!provider) return c.json({ detail: "provider 不能为空" }, 400);
    const type = body.type === "api_key" ? "api_key" : "oauth";
    const res = await call("model_login", sessionId, { provider, type });
    return res.ok ? c.json(res.result) : c.json({ detail: res.detail }, 502);
  });

  app.post("/api/model-auth/logout", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const sessionId = readSessionId(body.session_id);
    const provider = readSessionId(body.provider);
    if (!sessionId) return c.json({ detail: "session_id 不能为空" }, 409);
    if (!provider) return c.json({ detail: "provider 不能为空" }, 400);
    const res = await call("model_logout", sessionId, { provider });
    return res.ok ? c.json(res.result) : c.json({ detail: res.detail }, 502);
  });

  return app;
}
