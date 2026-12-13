/**
 * tests/model-auth.test.ts — M3 模型 OAuth 路由门面。
 *
 * 不联网、不启动引擎：用 fake callRpc 验证参数门禁与方法转发。
 */

import { describe, expect, test } from "bun:test";

import { createModelAuthRoutes } from "../src/routes/model-auth";
import type { KernelRpcResult } from "../src/routes/chat-ws";

function makeApp(handler: (method: string, params: Record<string, unknown>) => KernelRpcResult) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const app = createModelAuthRoutes({
    callRpc: async (method, params) => {
      calls.push({ method, params });
      return handler(method, params);
    },
  });
  return { app, calls };
}

const H = { "content-type": "application/json" };

describe("model-auth routes（M3）", () => {
  test("缺 session_id → 409；登录缺 provider → 400", async () => {
    const { app, calls } = makeApp(() => ({ ok: true, result: { providers: [] } }));
    const noSession = await app.request("/api/model-auth/providers");
    expect(noSession.status).toBe(409);
    const noProvider = await app.request("/api/model-auth/login", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ session_id: "s1" }),
    });
    expect(noProvider.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  test("providers/status/login/logout 转发到正确 RPC 并透传结果", async () => {
    const { app, calls } = makeApp((method) => ({
      ok: true,
      result: method === "model_auth_providers"
        ? { ok: true, providers: [{ id: "anthropic" }] }
        : { ok: true, provider: "anthropic" },
    }));

    const list = await app.request("/api/model-auth/providers?session_id=s1");
    expect(list.status).toBe(200);
    expect(((await list.json()) as { providers: unknown[] }).providers).toHaveLength(1);

    const status = await app.request("/api/model-auth/status?session_id=s1&provider=anthropic");
    expect(status.status).toBe(200);

    const login = await app.request("/api/model-auth/login", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ session_id: "s1", provider: "anthropic", type: "oauth" }),
    });
    expect(login.status).toBe(200);

    const logout = await app.request("/api/model-auth/logout", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ session_id: "s1", provider: "anthropic" }),
    });
    expect(logout.status).toBe(200);

    expect(calls.map((call) => call.method)).toEqual([
      "model_auth_providers",
      "model_auth_status",
      "model_login",
      "model_logout",
    ]);
    expect(calls[2]!.params).toMatchObject({ session_id: "s1", provider: "anthropic", type: "oauth" });
  });

  test("RPC 失败 → 502 且保留错误信息", async () => {
    const { app } = makeApp(() => ({ ok: false, error: "no active session" }));
    const res = await app.request("/api/model-auth/providers?session_id=missing");
    expect(res.status).toBe(502);
    expect(((await res.json()) as { detail: string }).detail).toBe("no active session");
  });
});
