import { describe, expect, test } from "bun:test";

import { askUserTool, rejectPendingAskUser, requestUserAnswer, resolveUserAnswer } from "../src/tools/ask-user";

function parse(result: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

describe("ask_user 工具", () => {
  test("发出 ask_user 事件并在用户回答后返回结果", async () => {
    let interactionId = "";
    const tool = askUserTool({
      sessionId: "s-ask",
      sendEvent: (_sessionId, event) => {
        if (event.type !== "ask_user") return;
        interactionId = String(event.payload.interaction_id ?? "");
        queueMicrotask(() => resolveUserAnswer(interactionId, "管理层"));
      },
    });
    const result = await tool.execute("call-1", {
      question: "这份演示给谁看？",
      mode: "single_choice",
      options: ["管理层", "客户", "团队"],
    });
    expect(interactionId).not.toBe("");
    expect(parse(result)).toMatchObject({ ok: true, mode: "single_choice", answer: "管理层" });
  });

  test("多选返回数组；超时/取消返回空", async () => {
    let captured = "";
    const pending = requestUserAnswer({
      sessionId: "s-multi",
      toolName: "deck_apply",
      question: "保留哪些章节？",
      mode: "multi_choice",
      options: ["收入", "渠道", "计划"],
      sendEvent: (_sessionId, event) => {
        captured = String(event.payload.interaction_id ?? "");
        queueMicrotask(() => resolveUserAnswer(captured, ["收入", "计划"]));
      },
    });
    await expect(pending).resolves.toEqual(["收入", "计划"]);

    const cancelled = requestUserAnswer({
      sessionId: "s-cancel",
      toolName: "ask_user",
      question: "确认？",
      mode: "confirm",
      options: ["确认", "取消"],
      sendEvent: () => {
        rejectPendingAskUser("s-cancel", "closed");
      },
    });
    await expect(cancelled).resolves.toBeNull();
  });
});
