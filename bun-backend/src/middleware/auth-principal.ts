import type { Context, Next } from "hono";
import { extractWsToken, isWhitelistedForTest } from "./auth";
import { timingSafeEqualStr } from "./crypto-equal";

import {
  evaluateAdmissionEnvelope,
  peerIsLoopbackAddress,
} from "../services/public-admission";
import {
  verifyDeviceToken,
  writeRemoteAudit,
  type RemoteScope,
} from "../services/remote-auth";

export type Principal = { kind: "local" } | { kind: "remote"; deviceId: string; scopes: RemoteScope[] };

declare module "hono" {
  interface ContextVariableMap {
    maxmaPrincipal?: Principal;
  }
}

export function getPrincipal(c: Context): Principal | undefined {
  return c.get("maxmaPrincipal");
}

/** 路由内 scope 判定：无中间件 principal（独立挂载单测）按本机调用兼容处理。 */
export function effectivePrincipal(c: Context): Principal {
  return getPrincipal(c) ?? { kind: "local" };
}

export function principalHasScope(principal: Principal | undefined, scope: RemoteScope): boolean {
  if (!principal) return true; // 未挂中间件的独立路由测试沿用旧兼容路径
  if (principal.kind === "local") return true;
  return principal.scopes.includes(scope);
}

export function peerAddressOf(c: Context): string | undefined {
  const server = (c.env as { server?: { requestIP?: (req: Request) => { address?: string } | null } } | undefined)?.server;
  return server?.requestIP?.(c.req.raw)?.address;
}

function extractHttpToken(c: Context): string {
  const header = c.req.header("x-maxma-token");
  if (header) return header.trim();
  const bearer = c.req.header("authorization");
  if (bearer && /^bearer\s+/i.test(bearer)) return bearer.replace(/^bearer\s+/i, "").trim();
  const qs = c.req.query("token");
  if (qs && qs.length >= 8 && !qs.startsWith("-")) return qs;
  return "";
}

function errBody(code: string, message: string) {
  return { detail: message, error: { code, message, retryable: false } };
}

/** 远程 Principal 只能访问显式开放的运行时入口路径（白名单收窄）。 */
function remotePathAllowed(path: string): boolean {
  return path.startsWith("/api/runtime/");
}

function checkRemoteRuntimeScopeForRoute(c: Context, path: string, method: string, principal: Extract<Principal, { kind: "remote" }>): string | null {
  if (method === "GET" || method === "HEAD") {
    return principal.scopes.includes("runtime:read") ? null : "runtime:read";
  }
  if (method === "POST" && path.endsWith("/commands")) {
    // 具体 kind 在 routes/runtime.ts 按 session_state vs prompt/cancel/deck/canvas 精确校验
    return principal.scopes.includes("runtime:read") || principal.scopes.includes("runtime:write") ? null : "runtime:read";
  }
  // presence 等非 commands 写入按 runtime:write
  return principal.scopes.includes("runtime:write") ? null : "runtime:write";
}

export function createPrincipalAuthMiddleware(expectedToken: () => string) {
  return async function principalAuthMiddleware(c: Context, next: Next) {
    const url = new URL(c.req.url);
    const path = url.pathname;
    const method = c.req.method.toUpperCase();
    if (!path.startsWith("/api/") && !path.startsWith("/ws/")) return next();
    if (method === "OPTIONS") return next();

    const peerAddress = peerAddressOf(c);
    const isNonLoopbackPeer = Boolean(peerAddress && !peerIsLoopbackAddress(peerAddress));
    const token = extractHttpToken(c);

    // 远程设备兑换配对码：不要求已登录 token，但仍受 remoteAccess 开关与 Host 白名单硬约束。
    if (path === "/api/remote/pair" && method === "POST") {
      const envelope = evaluateAdmissionEnvelope(peerAddress, c.req.header("host"));
      if (!envelope.ok) {
        writeRemoteAudit("remote_pair_admission_denied", peerAddress ?? "unknown", `${envelope.code} on /api/remote/pair`, "error");
        return c.json(errBody(envelope.code, envelope.message), envelope.status);
      }
      return next();
    }

    if (path === "/api/auth/token") {
      if (isNonLoopbackPeer) {
        writeRemoteAudit("remote_local_token_denied", peerAddress ?? "unknown", "非本机尝试获取本机全权 token", "error");
        return c.json(errBody("LOOPBACK_ONLY", "Token 仅允许本机回环访问"), 403);
      }
      if (token && token !== expectedToken()) {
        writeRemoteAudit("remote_local_token_denied", "loopback-device-token", "远程/非本机凭据尝试换取本机全权 token", "error");
        return c.json(errBody("REMOTE_TOKEN_FORBIDDEN", "设备令牌不能换取本机全权 token"), 403);
      }
      return next();
    }

    if (isWhitelistedForTest(path, method)) {
      if (isNonLoopbackPeer) {
        const envelope = evaluateAdmissionEnvelope(peerAddress, c.req.header("host"));
        if (!envelope.ok) {
          writeRemoteAudit("remote_admission_denied", peerAddress ?? "unknown", `白名单路径 ${envelope.code} ${method} ${path}`, "error");
          return c.json(errBody(envelope.code, envelope.message), envelope.status);
        }
        return next();
      }
      c.set("maxmaPrincipal", { kind: "local" });
      return next();
    }

    if (isNonLoopbackPeer) {
      const envelope = evaluateAdmissionEnvelope(peerAddress, c.req.header("host"));
      if (!envelope.ok) {
        writeRemoteAudit("remote_admission_denied", peerAddress ?? "unknown", `${envelope.code} ${method} ${path}`, "error");
        return c.json(errBody(envelope.code, envelope.message), envelope.status);
      }
      const verified = verifyDeviceToken(token);
      if (!verified.ok) {
        const code = verified.reason === "revoked" ? "REMOTE_TOKEN_REVOKED" : verified.reason === "expired" ? "REMOTE_TOKEN_EXPIRED" : "REMOTE_TOKEN_INVALID";
        writeRemoteAudit("remote_auth_failed", peerAddress ?? "unknown", `${code} ${method} ${path}`, "error");
        return c.json(errBody(code, "远程设备令牌无效、已过期或已吊销"), 401);
      }
      const principal: Principal = { kind: "remote", deviceId: verified.device.id, scopes: verified.device.scopes };
      if (!remotePathAllowed(path)) {
        writeRemoteAudit("remote_scope_denied", verified.device.id, `远程令牌访问未开放接口 ${method} ${path}`, "error");
        return c.json(errBody("REMOTE_SCOPE_FORBIDDEN", "远程设备令牌无权访问该接口"), 403);
      }
      const need = checkRemoteRuntimeScopeForRoute(c, path, method, principal);
      if (need) {
        writeRemoteAudit("remote_scope_denied", verified.device.id, `缺少 scope ${need}：${method} ${path}`, "error");
        return c.json(errBody("SCOPE_FORBIDDEN", `缺少权限范围：${need}`), 403);
      }
      c.set("maxmaPrincipal", principal);
      return next();
    }

    // loopback（或无 socket requestIP 的进程内测试调用）：本机 token 直接 local；设备 token 按远程主体与 scope 约束。
    const expectedLocal = expectedToken();
    if (token && expectedLocal && timingSafeEqualStr(token, expectedLocal)) {
      c.set("maxmaPrincipal", { kind: "local" });
      return next();
    }
    if (token && token.startsWith("maxma_rt_")) {
      const verified = verifyDeviceToken(token);
      if (verified.ok) {
        const principal: Extract<Principal, { kind: "remote" }> = { kind: "remote", deviceId: verified.device.id, scopes: verified.device.scopes };
        if (!remotePathAllowed(path)) {
          writeRemoteAudit("remote_scope_denied", verified.device.id, `设备令牌访问未开放接口 ${method} ${path}`, "error");
          return c.json(errBody("REMOTE_SCOPE_FORBIDDEN", "设备令牌无权访问该接口"), 403);
        }
        const need = checkRemoteRuntimeScopeForRoute(c, path, method, principal);
        if (need) {
          writeRemoteAudit("remote_scope_denied", verified.device.id, `缺少 scope ${need}：${method} ${path}`, "error");
          return c.json(errBody("SCOPE_FORBIDDEN", `缺少权限范围：${need}`), 403);
        }
        c.set("maxmaPrincipal", principal);
        return next();
      }
    }
    return c.json({ detail: "Unauthorized — X-Maxma-Token 缺失或不匹配" }, 401);
  };
}

export type WsPrincipalDecision =
  | { ok: true; principal: Principal }
  | { ok: false; status: 401 | 403; code: string; message: string };

export function resolveWsUpgradePrincipal(
  req: Request,
  protocols: string[],
  peerAddress: string | undefined,
  localToken: string,
): WsPrincipalDecision {
  const authHeader = req.headers.get("authorization");
  const bearer = authHeader && /^bearer\s+/i.test(authHeader) ? authHeader.replace(/^bearer\s+/i, "").trim() : "";
  const token = bearer || extractWsToken(req, protocols);
  const isNonLoopbackPeer = Boolean(peerAddress && !peerIsLoopbackAddress(peerAddress));
  if (isNonLoopbackPeer) {
    const envelope = evaluateAdmissionEnvelope(peerAddress, req.headers.get("host"));
    if (!envelope.ok) {
      writeRemoteAudit("remote_admission_denied", peerAddress ?? "unknown", `WS ${envelope.code}`, "error");
      return { ok: false, status: 403, code: envelope.code, message: envelope.message };
    }
    const verified = verifyDeviceToken(token);
    if (!verified.ok) {
      writeRemoteAudit("remote_auth_failed", peerAddress ?? "unknown", "WS 设备令牌无效/过期/吊销", "error");
      return { ok: false, status: 401, code: "REMOTE_TOKEN_INVALID", message: "设备令牌无效或已失效" };
    }
    return { ok: true, principal: { kind: "remote", deviceId: verified.device.id, scopes: verified.device.scopes } };
  }
  if (token && token === localToken) return { ok: true, principal: { kind: "local" } };
  if (token && token.startsWith("maxma_rt_")) {
    const verified = verifyDeviceToken(token);
    if (verified.ok) return { ok: true, principal: { kind: "remote", deviceId: verified.device.id, scopes: verified.device.scopes } };
  }
  return { ok: false, status: 401, code: "UNAUTHORIZED", message: "Unauthorized" };
}

export function principalAllowsWsMessage(principal: Principal | undefined, msgType: string): boolean {
  if (!principal || principal.kind === "local") return true;
  if (msgType === "ping") return true;
  return principal.scopes.includes("runtime:write");
}
