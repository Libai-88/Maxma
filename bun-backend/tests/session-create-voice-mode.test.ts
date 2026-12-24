import { describe, expect, test } from "bun:test";
import { Hono } from "hono";

import { registerSessionCreate } from "../src/routes/sessions/register-session-create";
import type { SessionsRouteCtx } from "../src/routes/sessions/context";

function setup() {
  const calls: Array<Record<string, unknown>> = [];
  const app = new Hono();
  const ctx = {
    app,
    deps: { hub: { sessions: new Map() } },
    createSessionViaKernel: async (extra: Record<string, unknown>) => {
      calls.push(extra);
      return { ok: true as const, result: { session_id: "c".repeat(32), diagnostics: [] } };
    },
    rehydrateMw: () => async (_c: unknown, next: () => Promise<void>) => next(),
  } as unknown as SessionsRouteCtx;
  registerSessionCreate(ctx);
  return { app, calls };
}

describe("POST /api/sessions runtime_mode 透传白名单", () => {
  test("仅透传精确字面量 'desktop-voice'，其他值或缺省一律不下发 runtime_mode", async () => {
    const { app, calls } = setup();
    const r1 = await app.request("/api/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runtime_mode: "desktop-voice" }) });
    expect(r1.status).toBe(200);
    expect(calls[0]).toMatchObject({ runtime_mode: "desktop-voice" });

    await app.request("/api/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runtime_mode: "evil-mode" }) });
    expect(calls[1] && "runtime_mode" in calls[1]).toBe(false);

    await app.request("/api/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) });
    expect(calls[2] && "runtime_mode" in calls[2]).toBe(false);
  });
});
