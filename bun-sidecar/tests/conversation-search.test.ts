/**
 * tests/conversation-search.test.ts — 会话内历史检索（R22）。
 *
 * 覆盖：早期细节命中、游标向前翻页不重复、只搜本会话、base64/工具大输出不进
 * snippet、压缩摘要（消息与 entry 两种真实引擎形状）、limit 钳制、object_search
 * 默认 kind 保持旧契约、开关关闭时的结构化不可用、以及无注入时的磁盘会话回落。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { loadPersistedConversation, searchConversationMessages } from "../src/tools/conversation-search";
import { objectSearchTool } from "../src/tools/object-search";
import { addMaterial, closeAgentStoreDbs } from "../src/store/agent-store";
import { sessionDir } from "../src/kernel/session-catalog";
import { buildPiCustomTools } from "../src/kernel/tools";

let dir = "";
const saved = {
  db: process.env.MAXMA_AGENT_STORE_DB,
  data: process.env.MAXMA_DATA_DIR,
  agent: process.env.PI_CODING_AGENT_DIR,
  flag: process.env.MAXMA_CONVERSATION_SEARCH,
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-conv-search-"));
  closeAgentStoreDbs();
  process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "agent-store.db");
  process.env.MAXMA_DATA_DIR = dir;
  process.env.PI_CODING_AGENT_DIR = path.join(dir, "pi");
  delete process.env.MAXMA_CONVERSATION_SEARCH;
});

afterEach(() => {
  closeAgentStoreDbs();
  if (saved.db === undefined) delete process.env.MAXMA_AGENT_STORE_DB;
  else process.env.MAXMA_AGENT_STORE_DB = saved.db;
  if (saved.data === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = saved.data;
  if (saved.agent === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = saved.agent;
  if (saved.flag === undefined) delete process.env.MAXMA_CONVERSATION_SEARCH;
  else process.env.MAXMA_CONVERSATION_SEARCH = saved.flag;
  fs.rmSync(dir, { recursive: true, force: true });
});

type AnyResult = { content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> };
const parseBody = (result: { content: unknown[] }) => JSON.parse(String((result.content[0] as { text: string }).text));

const textMessage = (role: string, text: string, timestamp?: number) => ({
  role,
  content: [{ type: "text", text }],
  ...(timestamp !== undefined ? { timestamp } : {}),
});

const SESSION_ID = "0123456789abcdef0123456789abcdef";

describe("searchConversationMessages 核心检索", () => {
  test("命中第 1 条消息里的早期细节，长消息的 snippet 以命中点为中心", () => {
    const secret = "AURORA-7781";
    const long = `${"前置说明 ".repeat(200)}口令是 ${secret}${" 尾部填充".repeat(200)}`;
    const messages = [textMessage("user", long), ...Array.from({ length: 59 }, (_, i) => textMessage("assistant", `第 ${i + 2} 轮回复`))];

    const found = searchConversationMessages({ messages, query: secret });
    expect(found.items).toHaveLength(1);
    const hit = found.items[0]!;
    expect(hit.index).toBe(0);
    expect(hit.role).toBe("user");
    expect(hit.snippet).toContain(secret);
    expect(hit.snippet.length).toBeLessThanOrEqual(800);
    expect(hit.snippet.startsWith("…")).toBe(true);
    expect(found.nextCursor).toBeNull();
    expect(found.totalScanned).toBe(60);
  });

  test("cursor 向前翻页覆盖全部命中且不重复，末页 nextCursor 为 null", () => {
    const messages = Array.from({ length: 23 }, (_, i) => textMessage(i % 2 ? "assistant" : "user", `第 ${i} 条提到灯塔计划`));
    const seen: number[] = [];
    let cursor: number | undefined;
    let guard = 0;
    for (;;) {
      const page = searchConversationMessages({ messages, query: "灯塔计划", ...(cursor !== undefined ? { cursor } : {}), limit: 5 });
      expect(page.items.length).toBeLessThanOrEqual(5);
      for (const item of page.items) seen.push(item.index);
      if (page.nextCursor === null) break;
      expect(page.nextCursor).toBe(page.items[page.items.length - 1]!.index);
      cursor = page.nextCursor;
      guard += 1;
      if (guard > 10) throw new Error("游标没有收敛");
    }
    expect(seen).toHaveLength(23);
    expect(new Set(seen).size).toBe(23);
    expect([...seen].sort((a, b) => b - a)).toEqual(seen);
    expect(seen[seen.length - 1]).toBe(0);
  });

  test("多 token 先按全部命中，全无命中才退回任一 token；排序恒为 index 倒序", () => {
    const messages = [
      textMessage("user", "灯塔 与 计划 都在这一条"),
      textMessage("assistant", "另一条只有灯塔"),
      textMessage("user", "毫不相干"),
    ];
    const both = searchConversationMessages({ messages, query: "灯塔 计划" });
    expect(both.items.map((item) => item.index)).toEqual([0]);

    const loose = searchConversationMessages({ messages, query: "灯塔 计划 未出现" });
    expect(loose.items.map((item) => item.index)).toEqual([1, 0]);
  });

  test("base64 图片块、thinking 块与超大工具输出都不进入 snippet", () => {
    const blob = "QUJD".repeat(120);
    const messages = [
      {
        role: "user",
        content: [
          { type: "image", mimeType: "image/png", data: `data:image/png;base64,${blob}` },
          { type: "thinking", thinking: "内部推理关键字 ZEBRA-9" },
          { type: "text", text: `截图说明 ${blob} 结束` },
        ],
      },
      { role: "toolResult", toolName: "material_get", content: [{ type: "text", text: `工具噪声 ${"Z".repeat(3000)}` }] },
    ];

    const fromImage = searchConversationMessages({ messages, query: "data:image" });
    expect(fromImage.items).toHaveLength(0);
    const fromThinking = searchConversationMessages({ messages, query: "ZEBRA-9" });
    expect(fromThinking.items).toHaveLength(0);
    const fromToolNoise = searchConversationMessages({ messages, query: "工具噪声" });
    expect(fromToolNoise.items).toHaveLength(0);

    const fromText = searchConversationMessages({ messages, query: "截图说明" });
    expect(fromText.items).toHaveLength(1);
    const snippet = fromText.items[0]!.snippet;
    expect(snippet).toContain("[blob]");
    expect(snippet).not.toContain("QUJDQUJDQUJD");
    expect(snippet.length).toBeLessThanOrEqual(800);

    const fromBase64 = searchConversationMessages({ messages, query: "QUJDQUJD" });
    expect(fromBase64.items).toHaveLength(0);
  });

  test("压缩摘要：pi 的 compactionSummary 消息与 entries 里的 compaction 条目都能被检索", () => {
    const messages = [
      { role: "compactionSummary", summary: "早期结论：预算上限 42 万元", tokensBefore: 9000, timestamp: 1_700_000_000_000 },
      textMessage("assistant", "压缩之后的新回复"),
    ];
    const fromMessage = searchConversationMessages({ messages, query: "42 万元" });
    expect(fromMessage.items).toHaveLength(1);
    expect(fromMessage.items[0]).toMatchObject({ index: 0, role: "compaction", timestamp: 1_700_000_000_000 });

    const entries = [
      { type: "message", id: "e1", message: textMessage("user", "普通消息") },
      { type: "compaction", id: "c1", summary: "更早的摘要：代号 BLUEFIN", timestamp: "2026-01-01T00:00:00.000Z" },
    ];
    const fromEntries = searchConversationMessages({ messages: [textMessage("user", "普通消息")], entries, query: "BLUEFIN" });
    expect(fromEntries.items).toHaveLength(1);
    expect(fromEntries.items[0]).toMatchObject({ index: -1, role: "compaction", sourceRef: "entry:c1" });
    expect(fromEntries.items[0]!.timestamp).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
    // 负下标同样遵守「不含上界」：cursor=-1 之后没有更早条目
    expect(searchConversationMessages({ messages: [textMessage("user", "普通消息")], entries, query: "BLUEFIN", cursor: -1 }).items).toHaveLength(0);
  });

  test("limit 钳制：[1, 10]，默认 5，越界与非法值安全收敛", () => {
    const messages = Array.from({ length: 20 }, (_, i) => textMessage("user", `第 ${i} 条 通用关键词`));
    expect(searchConversationMessages({ messages, query: "通用关键词" }).items).toHaveLength(5);
    expect(searchConversationMessages({ messages, query: "通用关键词", limit: 99 }).items).toHaveLength(10);
    expect(searchConversationMessages({ messages, query: "通用关键词", limit: 0 }).items).toHaveLength(1);
    expect(searchConversationMessages({ messages, query: "通用关键词", limit: -3 }).items).toHaveLength(1);
    expect(searchConversationMessages({ messages, query: "通用关键词", limit: Number.NaN }).items).toHaveLength(5);
    expect(searchConversationMessages({ messages, query: "通用关键词", limit: Number.POSITIVE_INFINITY }).items).toHaveLength(5);
  });

  test("空 query 等价于列出最近消息，可用游标一路翻到最早", () => {
    const messages = Array.from({ length: 8 }, (_, i) => textMessage("user", `消息 ${i}`));
    const first = searchConversationMessages({ messages, query: "   ", limit: 3 });
    expect(first.items.map((item) => item.index)).toEqual([7, 6, 5]);
    expect(first.nextCursor).toBe(5);
    const second = searchConversationMessages({ messages, query: "", limit: 3, cursor: first.nextCursor! });
    expect(second.items.map((item) => item.index)).toEqual([4, 3, 2]);
    expect(searchConversationMessages({ messages: [], query: "任意" })).toEqual({ items: [], nextCursor: null, totalScanned: 0 });
  });
});

describe("object_search(kind=conversation) 工具面", () => {
  test("只搜本会话：A 与 B 同关键词不串结果，跨会话 sessionId 被拒", async () => {
    const messagesA = [textMessage("user", "A 会话：季度留存口径 63.5%"), textMessage("assistant", "收到")];
    const messagesB = [textMessage("user", "B 会话：季度留存口径 99.9% 机密")];
    const tool = objectSearchTool({ sessionId: "s-a", getSessionMessages: () => messagesA });

    const body = parseBody(await tool.execute("c1", { query: "季度留存", kind: "conversation" }));
    expect(body.ok).toBe(true);
    expect(body.kind).toBe("conversation");
    expect(body.sessionId).toBe("s-a");
    expect(body.items).toHaveLength(1);
    expect(body.items[0].snippet).toContain("63.5%");
    expect(JSON.stringify(body)).not.toContain("99.9%");
    expect(messagesB[0]!.content[0]!.text).toContain("99.9%");

    const cross = parseBody(await tool.execute("c2", { query: "季度留存", kind: "conversation", sessionId: "s-b" }));
    expect(cross).toMatchObject({ ok: false, code: "SESSION_MISMATCH", failureKind: "invalid_input" });
  });

  test("返回分页游标与 sourceRefs，翻页不重复", async () => {
    const messages = Array.from({ length: 7 }, (_, i) => textMessage("user", `第 ${i} 条 交付清单`));
    const tool = objectSearchTool({ sessionId: "s-a", getSessionMessages: () => messages });

    const first = await tool.execute("p1", { query: "交付清单", kind: "conversation", limit: 3 }) as AnyResult & { details?: { nextCursor?: number; sourceRefs?: string[] } };
    const firstBody = parseBody(first);
    expect(firstBody.items.map((item: { index: number }) => item.index)).toEqual([6, 5, 4]);
    expect(firstBody.nextCursor).toBe(4);
    expect(firstBody.hint).toContain("cursor=4");
    expect(first.details?.nextCursor).toBe(4);
    expect(first.details?.sourceRefs).toEqual(["message:6", "message:5", "message:4"]);

    const secondBody = parseBody(await tool.execute("p2", { query: "交付清单", kind: "conversation", limit: 3, cursor: firstBody.nextCursor }));
    expect(secondBody.items.map((item: { index: number }) => item.index)).toEqual([3, 2, 1]);
    const thirdBody = parseBody(await tool.execute("p3", { query: "交付清单", kind: "conversation", limit: 3, cursor: secondBody.nextCursor }));
    expect(thirdBody.items.map((item: { index: number }) => item.index)).toEqual([0]);
    expect(thirdBody.nextCursor).toBeNull();
  });

  test("kind 缺省与 kind=object 保持旧契约，响应里不出现 kind 字段", async () => {
    const material = addMaterial({ sessionId: "s-a", kind: "text", title: "北极星口径", source: "用户提供", content: "北极星核心指标是季度留存 63.5%" });
    const tool = objectSearchTool({ sessionId: "s-a" });

    const legacy = parseBody(await tool.execute("l1", { query: "63.5%" }));
    expect(legacy.ok).toBe(true);
    expect(legacy.sessionId).toBe("s-a");
    expect(legacy.count).toBe(legacy.results.length);
    expect(legacy.results.some((row: { id: string }) => row.id === material.id)).toBe(true);
    expect("kind" in legacy).toBe(false);
    expect("items" in legacy).toBe(false);

    const explicit = parseBody(await tool.execute("l2", { query: "63.5%", kind: "object" }));
    expect(explicit).toEqual(legacy);

    const badKind = parseBody(await tool.execute("l3", { query: "x", kind: "messages" }));
    expect(badKind).toMatchObject({ ok: false, code: "UNKNOWN_KIND", failureKind: "invalid_input" });
  });

  test("MAXMA_CONVERSATION_SEARCH=off 返回结构化不可用且不抛异常", async () => {
    process.env.MAXMA_CONVERSATION_SEARCH = "off";
    const tool = objectSearchTool({ sessionId: "s-a", getSessionMessages: () => [textMessage("user", "早期细节")] });
    const body = parseBody(await tool.execute("off-1", { query: "早期细节", kind: "conversation" }));
    expect(body).toMatchObject({ ok: false, failureKind: "unavailable", code: "CONVERSATION_SEARCH_DISABLED" });
    expect(body.hint).toBeTruthy();

    // 关闭只影响对话检索：对象检索照常可用
    const legacy = parseBody(await tool.execute("off-2", { query: "" }));
    expect(legacy.ok).toBe(true);
  });

  test("没有注入实时消息时回落到磁盘 session JSONL；找不到会话返回空结果", async () => {
    const target = sessionDir(dir);
    fs.mkdirSync(target, { recursive: true });
    const file = path.join(target, `2026-12-24T10-00-00-000Z_${SESSION_ID}.jsonl`);
    fs.writeFileSync(file, [
      JSON.stringify({ type: "session", version: 3, id: SESSION_ID, timestamp: "2026-12-24T10:00:00.000Z", cwd: dir }),
      JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: "2026-12-24T10:00:01.000Z", message: { role: "user", content: "磁盘里的早期约定：交付日是 3 月 17 日" } }),
      JSON.stringify({ type: "compaction", id: "c1", parentId: "m1", timestamp: "2026-12-24T10:00:02.000Z", summary: "压缩摘要：代号 SEAGLASS", tokensBefore: 8000 }),
      JSON.stringify({ type: "message", id: "m2", parentId: "c1", timestamp: "2026-12-24T10:00:03.000Z", message: { role: "assistant", content: [{ type: "text", text: "好的" }] } }),
      // 崩溃写入留下的半截行：解析失败必须被跳过，不能让整份历史检索失败
      '{"type":"message","id":"m3","message":{"role":"user","content":',
      "半截的非 JSON 行",
    ].join("\n") + "\n");

    const loaded = loadPersistedConversation(SESSION_ID);
    expect(Array.isArray(loaded)).toBe(true);
    expect(loaded).toHaveLength(3);

    const tool = objectSearchTool({ sessionId: SESSION_ID });
    const fromMessage = parseBody(await tool.execute("d1", { query: "3 月 17 日", kind: "conversation" }));
    expect(fromMessage.items).toHaveLength(1);
    expect(fromMessage.items[0]).toMatchObject({ index: 0, role: "user" });

    const fromCompaction = parseBody(await tool.execute("d2", { query: "SEAGLASS", kind: "conversation" }));
    expect(fromCompaction.items).toHaveLength(1);
    expect(fromCompaction.items[0]).toMatchObject({ index: 1, role: "compaction" });

    const missing = objectSearchTool({ sessionId: "fedcba9876543210fedcba9876543210" });
    const empty = parseBody(await missing.execute("d3", { query: "任意", kind: "conversation" }));
    expect(empty).toMatchObject({ ok: true, kind: "conversation", items: [], nextCursor: null, totalScanned: 0 });

    expect(loadPersistedConversation("not-a-session-id")).toBeNull();
  });

  test("注入的实时消息优先于磁盘文件，且读取异常时回落而不是抛错", async () => {
    const live = [textMessage("user", "内存里的最新事实 MEM-ONLY-1")];
    const liveTool = objectSearchTool({ sessionId: "s-live", getSessionMessages: () => live });
    const body = parseBody(await liveTool.execute("r1", { query: "MEM-ONLY-1", kind: "conversation" }));
    expect(body.items).toHaveLength(1);

    const broken = objectSearchTool({ sessionId: "s-broken", getSessionMessages: () => { throw new Error("session 已被替换"); } });
    const fallback = parseBody(await broken.execute("r2", { query: "任意", kind: "conversation" }));
    expect(fallback).toMatchObject({ ok: true, kind: "conversation", items: [], nextCursor: null, totalScanned: 0 });
  });

  test("会话工具装配：经 buildPiCustomTools 适配后仍能读到注入的实时消息", async () => {
    const messages = [textMessage("user", "装配路径里的早期事实 WIRE-42")];
    const tools = buildPiCustomTools(dir, [], { sessionId: "s-wire", cwd: dir, sendEvent() {}, getSessionMessages: () => messages });
    const tool = tools.find((item) => item.name === "object_search");
    expect(tool).toBeDefined();
    const out = await tool!.execute("w1", { query: "WIRE-42", kind: "conversation" }, undefined, undefined, undefined) as {
      content: Array<{ type: string; text?: string }>;
    };
    const body = parseBody(out);
    expect(body.kind).toBe("conversation");
    expect(body.items).toHaveLength(1);
    expect(body.items[0].snippet).toContain("WIRE-42");
  });
});
