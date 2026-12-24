import { describe, expect, test } from "bun:test";

import { adaptDescriptorToPi } from "../src/kernel/tools";
import {
  boundResult,
  describeDataUrl,
  projectToolResult,
  redactDataUrls,
  redactDataUrlsInText,
} from "../src/tools/result-projection";
import { deckApplyTool, deckCreateTool, deckReadTool, projectDeckSummary, type DeckToolContext } from "../src/tools/deck";
import { deckCommandBroker } from "../src/tools/deck-broker";
import type { MaxmaToolDescriptor } from "../src/tools/descriptor";

const context: DeckToolContext = {
  sessionId: "session-projection",
  cwd: process.cwd(),
  sendEvent: () => {},
};

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content[0]?.text ?? "";
}

function parse(result: { content: unknown[] }): Record<string, any> {
  return JSON.parse(textOf(result as { content: Array<{ type: string; text?: string }> }));
}

const PNG_DATA_URL = "data:image/png;base64," + "A".repeat(400);

const SUMMARY = {
  deckId: "deck_1",
  title: "Q3 经营复盘",
  aspect: "16:9",
  themeId: "ink",
  revision: 4,
  updatedAt: 1_700_000_000_000,
  slideCount: 3,
  slides: [
    {
      slideId: "s1", index: 0, layout: "cover", title: "Q3 经营复盘", notes: "开场先给结论",
      elements: [{ id: "e1", type: "text", role: "title", x: 80, y: 100, width: 600, height: 90, text: "Q3 经营复盘" }],
    },
    {
      slideId: "s2", index: 1, layout: "stats", title: "复购贡献增长 12%", notes: "口径：内部经营分析",
      elements: [
        { id: "e2", type: "text", role: "title", x: 80, y: 60, width: 600, height: 70, text: "复购贡献增长 12%" },
        { id: "e3", type: "text", role: "value", x: 80, y: 200, width: 300, height: 120, text: "12%" },
      ],
    },
    { slideId: "s3", index: 2, layout: "closing", title: "Q4 目标", notes: "", elements: [{ id: "e4", type: "text", x: 80, y: 60, width: 600, height: 70, text: "Q4 目标" }] },
  ],
};

describe("result-projection", () => {
  test("长 data URL 换成占位，普通字符串不动", () => {
    const redacted = redactDataUrls({ image: PNG_DATA_URL, note: "短文本", list: [PNG_DATA_URL] });
    expect(redacted.count).toBe(2);
    const value = redacted.value as { image: string; note: string; list: string[] };
    expect(value.image).toMatch(/^<image\/png \d+(B|KB|MB) 内嵌数据，已省略>$/);
    expect(value.note).toBe("短文本");
    expect(value.list[0]).toBe(value.image);
    expect(describeDataUrl("普通文本")).toBeNull();
    expect(describeDataUrl("data:image/png,raw-not-base64")).toBeNull();
  });

  test("文本里的内联 data URL 也被脱敏", () => {
    const { text, count } = redactDataUrlsInText(`前文 ${PNG_DATA_URL} 后文`);
    expect(count).toBe(1);
    expect(text).not.toContain("base64,");
    expect(text).toContain("已省略");
  });

  test("超出预算的数组被逐轮收缩并附说明", () => {
    const items = Array.from({ length: 400 }, (_, index) => ({ id: `e${index}`, text: "要点".repeat(40) }));
    const bounded = boundResult({ ok: true, elements: items }, { maxChars: 2_000 });
    expect(bounded.truncated).toBe(true);
    expect(bounded.chars).toBeLessThanOrEqual(2_000);
    expect(bounded.notes.length).toBeGreaterThan(0);
    const kept = (bounded.payload as { elements: unknown[] }).elements;
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(items.length);
  });

  test("预算内的小载荷原样返回", () => {
    const payload = { ok: true, slides: [1, 2, 3] };
    const bounded = boundResult(payload, { maxChars: 4_000 });
    expect(bounded.truncated).toBe(false);
    expect(bounded.payload).toEqual(payload);
  });

  test("projectToolResult 保留 details 与图片块，只裁剪文本块", () => {
    const result = projectToolResult({
      content: [
        { type: "text", text: JSON.stringify({ ok: true, image: PNG_DATA_URL }) },
        { type: "image", data: "QUJD", mimeType: "image/png" },
      ],
      details: { image: PNG_DATA_URL },
    });
    const [textBlock, imageBlock] = result.content;
    expect(textBlock.type).toBe("text");
    expect(textBlock.type === "text" ? textBlock.text : "").not.toContain("base64,");
    expect(imageBlock.type === "image" ? imageBlock.data : "").toBe("QUJD");
    expect(JSON.stringify(result.details)).toContain("base64,");
  });

  test("适配层的出口也走投影：新增工具不会漏掉", async () => {
    const descriptor: MaxmaToolDescriptor = {
      name: "probe_tool",
      label: "探针",
      description: "返回超大结果",
      parameters: { type: "object", properties: {} },
      approval: "read",
      resultBudget: { maxChars: 1_000 },
      async execute() {
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, items: Array.from({ length: 200 }, (_, i) => `项${i}`.repeat(20)) }) }],
        };
      },
    };
    const tool = adaptDescriptorToPi(descriptor);
    const result = (await tool.execute("call-1", {}, undefined as never, undefined as never, undefined as never)) as {
      content: Array<{ type: string; text?: string }>;
    };
    const text = result.content[0]?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(1_000 + 600);
    expect(parse({ content: result.content }).resultProjection.truncated).toBe(true);
  });
});

describe("deck 回执投影", () => {
  test("projectDeckSummary 只展开改动页，其余页给索引", () => {
    const projected = projectDeckSummary(SUMMARY, { detail: "outline", detailedSlideIds: ["s2"] }) as Record<string, any>;
    expect(projected.slides[1].elements).toHaveLength(2);
    expect(projected.slides[1].elements[1].text).toBe("12%");
    expect(projected.slides[0].elements).toBeUndefined();
    expect(projected.slides[0].elementCount).toBe(1);
    expect(projected.slides[0].hasNotes).toBe(true);
    expect(projected.slides[2].hasNotes).toBeUndefined();
    expect(projected.slides[1].notes).toBe("口径：内部经营分析");
    expect(projected.omittedSlideDetails).toEqual(["s1", "s3"]);
  });

  test("projectDeckSummary 按页收窄", () => {
    const projected = projectDeckSummary(SUMMARY, { detail: "ids", slideIndexes: [1] }) as Record<string, any>;
    expect(projected.slides).toHaveLength(1);
    expect(projected.slides[0].slideId).toBe("s2");
  });

  test("deck_apply 回执不含 deck 字段，未改动页不再展开", async () => {
    const tool = deckApplyTool({
      ...context,
      sendEvent: (_sessionId, event) => {
        if (event.type !== "deck_command") return;
        deckCommandBroker.resolve("session-projection", {
          request_id: event.payload.request_id,
          result: {
            changed: true,
            revision: 4,
            addedSlideIds: [],
            addedElementIds: ["e3"],
            touchedSlideIds: ["s2"],
            selectedSlideId: "s2",
            messages: [],
            summary: SUMMARY,
            designReview: { score: 84, verdict: "good", issues: [] },
            runbook: { stage: "build", blockers: [] },
            deck: { id: "deck_1", slides: [] },
          },
        });
      },
    });
    const payload = parse(await tool.execute("call-1", { operations: [{ op: "add_element", slideId: "s2", element: { type: "text" } }] }));
    expect(payload.deck).toBeUndefined();
    expect(payload.summary.slides[1].elements).toHaveLength(2);
    expect(payload.summary.slides[0].elements).toBeUndefined();
    const size = textOf(await (async () => ({ content: [{ type: "text", text: JSON.stringify(payload) }] }))()).length;
    expect(size).toBeLessThan(3_000);
  });

  test("deck_read 默认只给索引；ids 给元素 id 与文字；full 给坐标", async () => {
    const readTool = () => deckReadTool({
      ...context,
      sendEvent: (_sessionId, event) => {
        if (event.type !== "deck_command") return;
        deckCommandBroker.resolve("session-projection", {
          request_id: event.payload.request_id,
          result: { ...SUMMARY, designReview: { score: 84 }, runbook: { stage: "build" } },
        });
      },
    });

    const outline = parse(await readTool().execute("call-1", {}));
    expect(outline.slides[0].elements).toBeUndefined();
    expect(outline.slides[0].elementCount).toBe(1);

    const ids = parse(await readTool().execute("call-2", { detail: "ids" }));
    expect(ids.slides[0].elements[0]).toEqual({ id: "e1", type: "text", role: "title", text: "Q3 经营复盘" });
    expect(ids.slides[0].elements[0].x).toBeUndefined();

    const full = parse(await readTool().execute("call-3", { detail: "full", slides: [2] }));
    expect(full.slides).toHaveLength(1);
    expect(full.slides[0].elements[0].x).toBe(80);
    expect(full.slides[0].elements[0].y).toBe(60);
  });

  test("deck_create 回执不带 deck 字段", async () => {
    const tool = deckCreateTool({
      ...context,
      sendEvent: (_sessionId, event) => {
        if (event.type !== "deck_command") return;
        deckCommandBroker.resolve("session-projection", {
          request_id: event.payload.request_id,
          result: {
            deckId: "deck_1",
            title: "季度复盘",
            revision: 0,
            summary: SUMMARY,
            designReview: { score: 70 },
            runbook: { stage: "brief" },
            deck: { id: "deck_1", slides: new Array(50).fill({ elements: [] }) },
          },
        });
      },
    });
    const payload = parse(await tool.execute("call-1", { title: "季度复盘" }));
    expect(payload.deck).toBeUndefined();
    expect(payload.summary.slides[0].elements[0].text).toBe("Q3 经营复盘");
    expect(textOf(await tool.execute("call-2", { title: "季度复盘" })).length).toBeLessThan(4_000);
  });
});
