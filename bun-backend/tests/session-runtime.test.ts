import { describe, expect, test, beforeEach, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeAgentStoreDbs } from "../../bun-sidecar/src/store/agent-store";
import { getAgentRun, listAgentRuns } from "../../bun-sidecar/src/store/run-store";

const runStoreDir = mkdtempSync(join(tmpdir(), "maxma-runtime-runs-"));
process.env.MAXMA_AGENT_STORE_DB = join(runStoreDir, "store.db");
beforeEach(() => closeAgentStoreDbs());
afterAll(() => { closeAgentStoreDbs(); rmSync(runStoreDir, { recursive: true, force: true }); });

import type { PiSessionRecord } from "../../bun-sidecar/src/kernel/bridge-pi";
import { createRuntimeRoutes } from "../src/routes/runtime";
import { SessionRuntimeRegistry } from "../src/services/session-runtime";

function fakeRecord(cwd = "D:/workspace"): PiSessionRecord {
  return {
    cwd,
    session: { isStreaming: false },
    currentGuard: null,
    approvalGate: { pendingCount: () => 0 },
    extensionUi: { pendingCount: () => 0 },
  } as unknown as PiSessionRecord;
}

describe("R11 SessionRuntimeRegistry", () => {
  test("为事件生成有序信封并限制 after 回放", () => {
    const sessions = new Map([["sid", fakeRecord()]]);
    const registry = new SessionRuntimeRegistry(sessions);
    const first = registry.recordEvent("sid", { type: "token", payload: { text: "a" } });
    const second = registry.recordEvent("sid", { type: "done", payload: { turn_id: "turn-1" } });
    if (!first || !second) throw new Error("Runtime event was not recorded");

    expect(first.seq).toBe(1);
    expect(second.seq).toBe(2);
    expect(second.runId).toBe("turn-1");
    expect(registry.getEvents("sid", 1)?.events.map((event) => event.type)).toEqual(["done"]);
    expect(registry.getSnapshot("sid")?.status).toBe("ready");
    expect(registry.getSnapshot("sid")?.eventEpoch).toBe(second.eventEpoch);
    expect(registry.getEvents("sid", 0, "old-epoch")?.reset).toBe(true);
    expect(registry.getEvents("sid", 0, second.eventEpoch)?.snapshot.eventSeq).toBe(2);
  });

  test("事件回放同时受事件数和字节上限约束", () => {
    const sessions = new Map([["sid-bytes", fakeRecord()]]);
    const registry = new SessionRuntimeRegistry(sessions);
    const payload = { text: "x".repeat(4000) };
    for (let i = 0; i < 256; i++) registry.recordEvent("sid-bytes", { type: "token", payload });
    const replay = registry.getEvents("sid-bytes", 0);
    expect(replay?.events.length).toBeLessThan(256);
    expect(replay?.truncated).toBe(true);
  });

  test("persists only lifecycle events with session-scoped run IDs and bounded receipts", () => {
    const sessions = new Map([["sid-a", fakeRecord()], ["sid-b", fakeRecord()]]);
    const registry = new SessionRuntimeRegistry(sessions);
    registry.recordEvent("sid-a", { type: "token", payload: { run_id: "call-1", token: "secret-token" } });
    expect(listAgentRuns("sid-a")).toHaveLength(0);
    const start = registry.recordEvent("sid-a", { type: "tool_start", payload: { tool_call_id: "call-1", tool_name: "search" } });
    const end = registry.recordEvent("sid-a", { type: "tool_end", payload: { run_id: "call-1", tool_call_id: "call-1", tool_name: "search", output: "x".repeat(10_000), tool_data: { materialIds: ["m1"], objectIds: ["o1"] } } });
    const other = registry.recordEvent("sid-b", { type: "tool_start", payload: { tool_call_id: "call-1", tool_name: "search" } });
    expect(start?.runId).toBe("chat:sid-a:call-1");
    expect(end?.runId).toBe(start?.runId);
    expect(other?.runId).toBe("chat:sid-b:call-1");
    expect((end?.payload as { run_id?: string; tool_data?: { runId?: string } }).run_id).toBe("chat:sid-a:call-1");
    expect((end?.payload as { tool_data?: { runId?: string } }).tool_data?.runId).toBe("chat:sid-a:call-1");
    const run = getAgentRun("chat:sid-a:call-1");
    expect(run).toMatchObject({ runId: "chat:sid-a:call-1", state: "succeeded", materialIds: ["m1"], objectIds: ["o1"] });
    expect(JSON.stringify(run?.receipt).length).toBeLessThan(1500);
    registry.recordEvent("sid-a", { type: "tool_start", payload: { tool_call_id: "call-1", tool_name: "search" } });
    expect(getAgentRun("chat:sid-a:call-1")?.state).toBe("succeeded");
  });

  test("R14 工具返回 ok:false 时 agent_runs 记为 failed 并保留 failureKind", () => {
    const sessions = new Map([["sid-fail", fakeRecord()]]);
    const registry = new SessionRuntimeRegistry(sessions);
    registry.recordEvent("sid-fail", { type: "tool_start", payload: { tool_call_id: "call-f1", tool_name: "deck_apply" } });
    registry.recordEvent("sid-fail", {
      type: "tool_end",
      payload: { run_id: "call-f1", tool_call_id: "call-f1", tool_name: "deck_apply", output: "{\"ok\":false}", tool_data: { ok: false, failureKind: "needs_confirmation", code: "NEEDS_CONFIRMATION", error: "大纲尚未确认" } },
    });
    const run = getAgentRun("chat:sid-fail:call-f1");
    expect(run?.state).toBe("failed");
    expect(run?.error).toContain("大纲尚未确认");
    expect((run?.receipt as { failureKind?: string } | null)?.failureKind).toBe("needs_confirmation");
  });

  test("REST 快照和事件恢复接口返回协议版本", async () => {
    const sid = "0123456789abcdef0123456789abcdef";
    const sessions = new Map([[sid, fakeRecord("D:/project")]]);
    const registry = new SessionRuntimeRegistry(sessions);
    registry.recordEvent(sid, { type: "ready", payload: {} });
    const app = createRuntimeRoutes({ sessions, registry, ensureLiveSession: async () => ({ ok: true }) });

    const snapshot = await app.request(`http://localhost/api/runtime/${sid}`);
    const events = await app.request(`http://localhost/api/runtime/${sid}/events?after=0`);
    expect(snapshot.status).toBe(200);
    expect((await snapshot.json() as { protocolVersion: number }).protocolVersion).toBe(1);
    expect((await events.json() as { events: unknown[] }).events).toHaveLength(1);
  });
});
