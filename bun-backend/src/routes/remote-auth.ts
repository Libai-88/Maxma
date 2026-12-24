import { Hono, type Context } from "hono";
import { requestIsLoopback } from "../middleware/loopback";
import { getPrincipal, peerAddressOf } from "../middleware/auth-principal";
import {
  createPairingCode,
  exchangePairingCode,
  listRemoteDevices,
  normalizeRemoteScopes,
  revokeRemoteDevice,
} from "../services/remote-auth";

function loopbackOnly(c: Context): boolean {
  return requestIsLoopback(c) && getPrincipal(c)?.kind !== "remote";
}

export function createRemoteAuthRoutes(): Hono {
  const app = new Hono();

  app.post("/api/remote/pairing-code", async (c) => {
    if (!loopbackOnly(c)) return c.json({ detail: "仅允许本机管理远程配对", error: { code: "LOOPBACK_ONLY" } }, 403);
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const scopes = body.scopes === undefined ? undefined : normalizeRemoteScopes(body.scopes);
    const { pairingCode, expiresAt } = createPairingCode({ ...(scopes ? { scopes } : {}), ...(typeof body.label === "string" ? { label: body.label } : {}) });
    return c.json({ ok: true, pairingCode, expiresAt });
  });

  app.get("/api/remote/devices", (c) => {
    if (!loopbackOnly(c)) return c.json({ detail: "仅允许本机查看远程设备", error: { code: "LOOPBACK_ONLY" } }, 403);
    return c.json({ ok: true, devices: listRemoteDevices() });
  });

  app.delete("/api/remote/devices/:id", (c) => {
    if (!loopbackOnly(c)) return c.json({ detail: "仅允许本机吊销远程设备", error: { code: "LOOPBACK_ONLY" } }, 403);
    const id = c.req.param("id");
    if (!revokeRemoteDevice(id)) return c.json({ detail: "设备不存在或已吊销", error: { code: "REMOTE_DEVICE_NOT_FOUND" } }, 404);
    return c.json({ ok: true });
  });

  app.post("/api/remote/pair", async (c) => {
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body.code !== "string") {
      return c.json({ detail: "缺少配对码 code", error: { code: "INVALID_INPUT", message: "缺少配对码 code", retryable: false } }, 400);
    }
    const result = exchangePairingCode({
      code: body.code,
      ip: peerAddressOf(c) ?? "unknown",
      ...(typeof body.label === "string" ? { label: body.label } : {}),
    });
    if (!result.ok) {
      return c.json({ detail: result.message, error: { code: result.code, message: result.message, retryable: result.status === 429 } }, result.status);
    }
    return c.json({ ok: true, deviceToken: result.deviceToken, device: result.device });
  });

  return app;
}
