import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { subscribePiSession } from "../src/kernel/bridge/subscribe";

const cleanup: Array<() => void> = [];

afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  delete process.env.MAXMA_REALTIME_PERF_FILE;
});

describe("subscribePiSession 实时性能遥测", () => {
  test("一轮含 tool_search 的事件流产出 ttftMs/cachedTokens/toolSearchCount，且抑制 recap 不污染", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-sub-perf-"));
    const file = path.join(dir, "perf.jsonl");
    process.env.MAXMA_REALTIME_PERF_FILE = file;
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    let handler: ((e: unknown) => void) | null = null;
    const record = {
      session: {
        subscribe(cb: (e: unknown) => void) { handler = cb; return () => { handler = null; }; },
        model: { id: "m1", provider: "p1" },
        abort: async () => {},
      },
      io: { sendEvent: () => {} },
      modelRequestStartedAt: null as number | null,
      latestRequestTelemetry: null,
      modelPriceStatus: "unknown",
      modelCacheStatus: "unknown",
      toolCallCount: 0,
      suppressEvents: false,
      currentGuard: null,
    };
    const unsub = subscribePiSession("s-perf", record as never, { sendEvent: () => {} } as never);
    cleanup.push(unsub);

    handler!({ type: "turn_start" });
    handler!({ type: "message_start", message: { role: "assistant" } });
    await new Promise((r) => setTimeout(r, 20));
    handler!({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "好" } });
    handler!({ type: "tool_execution_start", toolName: "tool_search", toolCallId: "c1", args: {} });
    handler!({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "好" }], usage: { prompt_tokens: 1000, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 640 } } } });
    handler!({ type: "agent_settled" });

    let lines = fs.readFileSync(file, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    const row = JSON.parse(lines[0]!);
    expect(row.kind).toBe("llm");
    expect(row.sessionId).toBe("s-perf");
    expect(row.cachedTokens).toBe(640);
    expect(row.promptTokens).toBe(1000);
    expect(row.toolSearchCount).toBe(1);
    expect(row.toolRoundtrips).toBe(1);
    expect(typeof row.ttftMs).toBe("number");
    expect(row.ttftMs).toBeGreaterThanOrEqual(10);

    // 无缓存字段回合：cachedTokens 必须为 null（新提示词由 session-lifecycle 重建游标）
    const { createTurnMetrics } = await import("../src/kernel/turn-metrics");
    (record as { turnMetrics?: unknown }).turnMetrics = createTurnMetrics();
    handler!({ type: "turn_start" });
    handler!({ type: "message_start", message: { role: "assistant" } });
    handler!({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "嗯" }], usage: { prompt_tokens: 50, completion_tokens: 2 } } });
    handler!({ type: "agent_settled" });
    lines = fs.readFileSync(file, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1]!).cachedTokens).toBeNull();
  });
});
