/**
 * tests/session-compact.test.ts — /compact 自定义摘要指令闭环（S4）。
 *
 * 直接挂载会话子路由，用一个只实现 compact() 的假会话验证：
 * 前端 body 的 custom_instructions 原样到达 pi 的 session.compact()。
 */

import { describe, expect, test } from "bun:test";

import { createSessionsRoutes, type SessionsDeps } from "../src/routes/sessions";

function fakeDeps(compact: (instructions?: string) => Promise<unknown>): SessionsDeps {
  const sid = "a".repeat(32);
  const record = {
    io: { send: () => {}, sendError: () => {}, sendEvent: () => {} },
    engine: "pi",
    session: { compact },
    unsubscribe: () => {},
    promptQueue: Promise.resolve(),
    currentGuard: null,
    toolCallCount: 0,
    permissionMode: "read_only",
    approvalGate: {},
    planMode: false,
    goalState: {},
    suppressEvents: false,
    modelRequestStartedAt: null,
    modelPriceStatus: "unknown",
    modelCacheStatus: "unknown",
    latestRequestTelemetry: null,
    requestFingerprintSecret: new Uint8Array(),
    requestFingerprintEpoch: "",
    extensionUi: { uiContext: {}, resolve: () => false, pendingCount: () => 0, rejectAll: () => {} },
  };
  return {
    version: "test",
    hub: {
      io: { send: () => {}, sendError: () => {}, sendEvent: () => {} },
      sessions: new Map([[sid, record as never]]),
      pendingPlans: new Map(),
    },
  };
}

describe("/compact 自定义指令", () => {
  test("custom_instructions 原样传给 session.compact", async () => {
    let captured: string | undefined;
    const deps = fakeDeps(async (instructions) => {
      captured = instructions;
      return { tokensBefore: 120, estimatedTokensAfter: 30 };
    });
    const app = createSessionsRoutes(deps);
    const sid = "a".repeat(32);

    const res = await app.request(`/api/sessions/${sid}/compact?keep_last=20`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ custom_instructions: "重点保留 API 设计与未决风险" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      compressed: true,
      tokens_before: 120,
      tokens_after: 30,
    });
    expect(captured).toBe("重点保留 API 设计与未决风险");
  });

  test("空 body 兼容旧客户端：不传 custom_instructions", async () => {
    let captured: string | undefined = "sentinel";
    const deps = fakeDeps(async (instructions) => {
      captured = instructions;
      return { tokensBefore: 1, estimatedTokensAfter: 1 };
    });
    const app = createSessionsRoutes(deps);
    const sid = "a".repeat(32);

    const res = await app.request(`/api/sessions/${sid}/compact`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(captured).toBeUndefined();
  });

  test("超过 4000 字在路由层拒绝，不调用引擎", async () => {
    let called = false;
    const deps = fakeDeps(async () => {
      called = true;
      return {};
    });
    const app = createSessionsRoutes(deps);
    const sid = "a".repeat(32);

    const res = await app.request(`/api/sessions/${sid}/compact`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ custom_instructions: "x".repeat(4001) }),
    });
    expect(res.status).toBe(400);
    expect(called).toBe(false);
  });
});
