/**
 * 复活/重连后的会话必须把事件发给当前的 WS，而不是创建它时的临时 io。
 * 真机症状：后端重启后旧会话能发 prompt、磁盘里出现 thinking，但 UI 一直显示
 * 「正在执行」且没有回答——事件全被临时 io 吞了。
 */
import { describe, expect, test } from "bun:test";
import { subscribePiSession, MAX_TOOL_CALLS_PER_TURN } from "../src/kernel/bridge-pi";
import type { PiBridgeIo } from "../src/kernel/bridge/shared";

function io() {
  const events: Array<{ type: string; payload?: unknown }> = [];
  return {
    events,
    bridge: {
      send: () => {},
      sendError: () => {},
      sendEvent: (_sid: string, event: { type: string; payload?: unknown }) => events.push(event),
    } satisfies PiBridgeIo,
  };
}

describe("会话事件出口换绑", () => {
  test("换绑后引擎事件去新 io，旧 io 收不到", () => {
    const first = io();
    const second = io();
    let emit: ((e: unknown) => void) | null = null;
    const record = {
      io: first.bridge,
      session: {
        subscribe: (cb: (e: unknown) => void) => { emit = cb; return () => {}; },
        abort: () => Promise.resolve(),
      },
      toolCallCount: MAX_TOOL_CALLS_PER_TURN,
      currentGuard: { done: false },
      suppressEvents: false,
      modelRequestStartedAt: null,
    } as any;
    subscribePiSession("s", record, first.bridge);
    record.io = second.bridge;
    emit!({ type: "tool_execution_start" });
    expect(first.events.length).toBe(0);
    expect(second.events.some((e) => e.type === "done")).toBe(true);
    expect(record.currentGuard.done).toBe(true);
  });
});
