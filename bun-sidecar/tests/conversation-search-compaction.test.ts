import { expect, test } from "bun:test";
import { objectSearchTool } from "../src/tools/object-search";
import { conversationTimelineFromEntries, searchConversationMessages } from "../src/tools/conversation-search";

test("object_search kind=conversation 经完整分支时间线检索到压缩前早期事实（不被活跃投影截断）", async () => {
  const fullBranch = [
    { type: "message", id: "m1", message: { role: "user", content: [{ type: "text", text: "本项目的极光密钥代号是极光-7749。" }] } },
    { type: "message", id: "m2", message: { role: "assistant", content: [{ type: "text", text: "已记住A" }] } },
    { type: "message", id: "m3", message: { role: "user", content: [{ type: "text", text: "琥珀研究编号是琥珀-5521。" }] } },
  ];
  const timeline = conversationTimelineFromEntries(fullBranch);
  // 模拟压缩后活跃 session.messages 只有摘要 + 当前提问（没有代号）
  const postCompactionActive = [
    { role: "compactionSummary", summary: "日常台账摘要（无代号）" },
    { role: "user", content: [{ type: "text", text: "极光密钥代号是什么？" }] },
  ];
  const tool = objectSearchTool({
    sessionId: "sess-full",
    getSessionMessages: () => postCompactionActive,
    getSessionTimeline: () => timeline,
  });
  const res = await tool.execute("call-1", { kind: "conversation", query: "极光密钥代号" });
  const text = res.content.map((c) => ("text" in c ? c.text : "")).join("");
  const parsed = JSON.parse(text) as { ok: boolean; kind: string; items: Array<{ snippet: string }> };
  expect(parsed.ok).toBe(true);
  expect(parsed.kind).toBe("conversation");
  expect(parsed.items.some((i) => i.snippet.includes("7749"))).toBe(true);
});

test("toolResult 回声命中不挤占同关键词的 user/assistant 命中，游标保持单调", () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "灯塔密码是 9917" }] },
    { role: "assistant", content: [{ type: "text", text: "收到 9917" }] },
    { role: "toolResult", toolName: "object_search", content: [{ type: "text", text: '{"query":"密码","text":"灯塔密码"}' }] },
  ];
  const found = searchConversationMessages({ messages, query: "密码" });
  expect(found.items.every((i) => i.role !== "toolResult")).toBe(true);
  expect(found.items.map((i) => i.index)).toEqual([0]);
});
