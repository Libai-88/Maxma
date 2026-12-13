/**
 * routes/mcp/oauth-routes.ts — MCP OAuth 的 5 个 HTTP 端点。
 *
 * 从 `routes/mcp.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 与 `routes/mcp-oauth.ts` 分工：那边是 OAuth 底层（pending states / code 交换 /
 * token 存取），这边只有路由编解码。命名用 `oauth-routes` 而不是 `oauth`
 * 就是为了不让人把两者搞混。
 *
 * `fail` 与 `readBody` 由 `routes/mcp.ts` 传入——它们是全路由共用的错误出口
 * 与请求体读取，放在这里会造出第二份实现。
 */

import type { Context, Hono } from "hono";

import {
  exchangeOauthCode,
  loadOauthTokens,
  newOauthState,
  oauthPendingStates,
  saveOauthTokens,
} from "../mcp-oauth";
import { loadPiMcpToken, removePiMcpToken, syncLegacyMcpTokens } from "../mcp-auth";
import { McpHttpError } from "../mcp-validation";
import type { ValidationError } from "./validate";
import { SMITHERY_REGISTRY_URL, fetchRegistry } from "./probe";

type FailFn = (c: Context, err: unknown) => Response;
type ReadBodyFn = (
  c: Context,
) => Promise<{ kind: "object"; value: Record<string, unknown> } | { kind: "error"; error: ValidationError }>;

function buildAuthorizeUrl(authEndpoint: string, params: Record<string, string>): string {
  const qs = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  return `${authEndpoint}?${qs}`;
}

export function registerOAuthRoutes(app: Hono, fail: FailFn, readBody: ReadBodyFn): void {
  // POST /mcp/oauth/authorize
  app.post("/api/mcp/oauth/authorize", async (c) => {
    const raw = await readBody(c);
    if (raw.kind !== "object") return c.json(raw.error, 422);
    const body = raw.value;
    const serverName = String(body.server_name ?? "");
    if (!serverName) return c.json({ detail: "server_name 不能为空" }, 400);

    const state = newOauthState();
    const defaultRedirect = `${new URL(c.req.url).origin}/api/mcp/oauth/callback`;
    const redirectUri = String(body.redirect_uri ?? "") || defaultRedirect;
    let authEndpoint = String(body.auth_endpoint ?? "");
    if (!authEndpoint) {
      try {
        const r = await fetchRegistry(`${SMITHERY_REGISTRY_URL}/${serverName}`);
        if (!("error" in r)) {
          const data = r.data as Record<string, unknown>;
          const oauthConfig = (data.oauth ?? data.auth ?? {}) as Record<string, unknown>;
          authEndpoint = String(oauthConfig.authorization_url ?? oauthConfig.authorize_url ?? "");
        }
      } catch {
        /* 静默降级 */
      }
    }
    if (!authEndpoint) authEndpoint = "https://auth.smithery.ai/authorize";

    const clientId = String(body.client_id ?? "") || "maxma-desktop";
    oauthPendingStates.set(state, {
      server_name: serverName,
      redirect_uri: redirectUri,
      client_id: clientId,
      created_at: Date.now() / 1000,
    });
    // 清理过期 state（>10 分钟）
    const now = Date.now() / 1000;
    for (const [k, v] of oauthPendingStates) {
      if (now - v.created_at > 600) oauthPendingStates.delete(k);
    }

    const params: Record<string, string> = {
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      state,
      server: serverName,
    };
    if (body.scope) params.scope = String(body.scope);

    return c.json({ auth_url: buildAuthorizeUrl(authEndpoint, params), state, server_name: serverName });
  });

  // POST /mcp/oauth/callback
  app.post("/api/mcp/oauth/callback", async (c) => {
    const raw = await readBody(c);
    if (raw.kind !== "object") return c.json(raw.error, 422);
    const body = raw.value;
    try {
      const result = await exchangeOauthCode(
        String(body.code ?? ""),
        String(body.state ?? ""),
        body.server_name ? String(body.server_name) : null,
      );
      return c.json(result);
    } catch (err) {
      return fail(c, err);
    }
  });

  // GET /mcp/oauth/callback（浏览器重定向，白名单免鉴权）
  app.get("/api/mcp/oauth/callback", async (c) => {
    const code = c.req.query("code") ?? "";
    const state = c.req.query("state") ?? "";
    const serverName = c.req.query("server_name") ?? null;
    let message: string;
    let ok: boolean;
    try {
      await exchangeOauthCode(code, state, serverName);
      message = "授权成功，请关闭此窗口返回应用。";
      ok = true;
    } catch (err) {
      if (err instanceof McpHttpError) {
        message = `授权失败：${err.detail}`;
        ok = false;
      } else {
        message = `授权失败：${String(err)}`;
        ok = false;
      }
    }
    const color = ok ? "#22c55e" : "#ef4444";
    const html = `<!DOCTYPE html>
<html lang="zh"><head><meta charset="utf-8"><title>MCP OAuth</title></head>
<body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#0f0f0f;color:#e5e5e5">
<div style="text-align:center">
<div style="font-size:48px;color:${color}">${ok ? "✓" : "✕"}</div>
<p style="font-size:16px">${message}</p>
</div>
<script>setTimeout(function(){window.close()},2500)</script>
</body></html>`;
    return new Response(html, {
      status: ok ? 200 : 400,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  });

  // GET /mcp/oauth/status/{server_name}
  app.get("/api/mcp/oauth/status/*", (c) => {
    const serverName = decodeURIComponent(c.req.path.split("/api/mcp/oauth/status/")[1] ?? "");
    const legacy = loadOauthTokens();
    // M2：旧 YAML → pi 原生存储的幂等补充。返回给界面的仍是统一的 OauthTokenInfo。
    syncLegacyMcpTokens(legacy);
    const piToken = loadPiMcpToken(serverName);
    const tokenInfo = piToken ?? legacy[serverName];
    if (!tokenInfo) {
      return c.json({ server_name: serverName, authorized: false, status: "not_authorized", source: "none" });
    }
    const expiresAt = Number(tokenInfo.expires_at ?? 0);
    const isExpired = expiresAt > 0 && Date.now() / 1000 > expiresAt;
    const hasRefresh = Boolean(tokenInfo.refresh_token);
    if (isExpired && !hasRefresh) {
      return c.json({
        server_name: serverName,
        authorized: false,
        status: "expired",
        authorized_at: tokenInfo.authorized_at ?? null,
        source: piToken ? "pi" : "legacy",
      });
    }
    return c.json({
      server_name: serverName,
      authorized: true,
      status: isExpired ? "expired" : "active",
      token_type: tokenInfo.token_type ?? "Bearer",
      scope: tokenInfo.scope ?? "",
      authorized_at: tokenInfo.authorized_at ?? null,
      expires_at: expiresAt,
      has_refresh_token: hasRefresh,
      source: piToken ? "pi" : "legacy",
    });
  });

  // POST /mcp/oauth/logout — 同时清旧 YAML 与 pi 原生存储，避免“登出后 401 又复活”。
  app.post("/api/mcp/oauth/logout", async (c) => {
    const raw = await readBody(c);
    if (raw.kind !== "object") return c.json(raw.error, 422);
    const serverName = String(raw.value.server_name ?? "");
    if (!serverName) return c.json({ detail: "server_name 不能为空" }, 400);
    const tokens = loadOauthTokens();
    const hadLegacy = serverName in tokens;
    if (hadLegacy) {
      delete tokens[serverName];
      saveOauthTokens(tokens);
    }
    const hadPi = removePiMcpToken(serverName);
    return c.json({ ok: true, server_name: serverName, removed: hadLegacy || hadPi });
  });
}
