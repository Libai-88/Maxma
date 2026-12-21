import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DeckCommandBroker, deckCommandBroker } from "../src/tools/deck-broker";
import {
  deckApplyTool,
  deckCreateTool,
  deckExportTool,
  deckImportTool,
  deckReadTool,
  type DeckToolContext,
} from "../src/tools/deck";
import { exportDeckToPptx } from "../src/tools/deck-pptx";
import { importPptxToDeck } from "../src/tools/deck-import";
import { buildPiCustomTools } from "../src/kernel/tools";
import { PathPolicy } from "../src/kernel/path-policy";
import { createDeckDoc } from "../../web/src/lib/deckLayouts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-deck-"));
  tempDirs.push(dir);
  return dir;
}

const context: DeckToolContext = {
  sessionId: "session-deck",
  cwd: process.cwd(),
  sendEvent: () => {},
};

function parse(result: { content: unknown[] }): Record<string, unknown> {
  return JSON.parse((result.content[0] as { text: string }).text);
}

describe("deck command broker", () => {
  test("发出 deck_command 并按 request_id + session 兑现回执", async () => {
    const broker = new DeckCommandBroker();
    let sentType = "";
    const reply = await broker.request("session-a", "read", {}, (sessionId, event) => {
      sentType = event.type;
      queueMicrotask(() => {
        broker.resolve(sessionId, { request_id: event.payload.request_id, result: { title: "季度复盘" } });
      });
    });
    expect(sentType).toBe("deck_command");
    expect(reply).toEqual({ ok: true, result: { title: "季度复盘" } });
    expect(broker.size).toBe(0);
  });

  test("其它会话的回执被丢弃并等到超时", async () => {
    const broker = new DeckCommandBroker();
    const reply = await broker.request("session-a", "read", {}, (_sessionId, event) => {
      queueMicrotask(() => {
        broker.resolve("session-b", { request_id: event.payload.request_id, result: { leaked: true } });
      });
    }, 60);
    expect(reply.ok).toBe(false);
    expect(reply.error).toContain("超时");
  });

  test("cancelSession 拒绝该会话所有在途命令", async () => {
    const broker = new DeckCommandBroker();
    const reply = broker.request("session-a", "export", {}, () => {
      queueMicrotask(() => broker.cancelSession("session-a"));
    }, 5_000);
    expect(await reply).toEqual({ ok: false, error: "会话已结束，演示命令取消" });
  });
});

describe("deck tools wiring", () => {
  test("只有拿到会话上下文才注册演示工具", () => {
    const withDeck = buildPiCustomTools(undefined, [], context).map((tool) => tool.name);
    for (const name of ["deck_create", "deck_read", "deck_apply", "deck_export", "deck_import"]) {
      expect(withDeck).toContain(name);
    }
    const withoutDeck = buildPiCustomTools(undefined, []).map((tool) => tool.name);
    expect(withoutDeck).not.toContain("deck_create");
  });

  test("deck_create 把渲染端摘要包成模型可读 JSON", async () => {
    const tool = deckCreateTool({
      ...context,
      sendEvent: (_sessionId, event) => {
        deckCommandBroker.resolve("session-deck", {
          request_id: event.payload.request_id,
          result: { deckId: "deck_1", title: "季度复盘", revision: 0 },
        });
      },
    });
    const result = await tool.execute("call-1", { title: "季度复盘" });
    expect(parse(result)).toMatchObject({ ok: true, deckId: "deck_1", title: "季度复盘" });
  });

  test("deck_apply 拒绝非数组 operations", async () => {
    const tool = deckApplyTool(context);
    const result = await tool.execute("call-2", { operations: "not-an-array" });
    const payload = parse(result);
    expect(payload.ok).toBe(false);
    expect(String(payload.error)).toContain("operations 必须是数组");
  });

  test("deck_apply 把本地图片路径转成 data URL", async () => {
    const dir = tempDir();
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const imagePath = path.join(dir, "封面 图.png");
    fs.writeFileSync(imagePath, Buffer.from(png, "base64"));
    let sent: Record<string, unknown>[] = [];
    const tool = deckApplyTool({
      ...context,
      cwd: dir,
      pathPolicy: new PathPolicy({ cwd: dir, roots: [dir] }),
      sendEvent: (_sessionId, event) => {
        const args = event.payload.args as { operations?: Record<string, unknown>[] };
        sent = args.operations ?? [];
        deckCommandBroker.resolve("session-deck", {
          request_id: event.payload.request_id,
          result: { changed: true, revision: 1, addedSlideIds: [], addedElementIds: ["el_1"] },
        });
      },
    });
    const result = await tool.execute("call-3", {
      operations: [{ op: "add_image", imagePath, x: 80, y: 160, width: 400, height: 260 }],
    });
    expect(parse(result)).toMatchObject({ ok: true, changed: true, revision: 1 });
    const element = sent[0]?.element as Record<string, unknown>;
    expect(sent[0]?.op).toBe("add_element");
    expect(element.src).toBe(`data:image/png;base64,${png}`);
    expect(element.imagePath).toBeUndefined();
  });

  test("deck_apply 拒绝工作区外的图片路径", async () => {
    const dir = tempDir();
    const outside = path.join(tempDir(), "outside.png");
    fs.writeFileSync(outside, "x");
    const tool = deckApplyTool({
      ...context,
      cwd: dir,
      pathPolicy: new PathPolicy({ cwd: dir, roots: [dir] }),
    });
    const result = await tool.execute("call-4", {
      operations: [{ op: "add_image", imagePath: outside, x: 0, y: 0, width: 100, height: 100 }],
    });
    const payload = parse(result);
    expect(payload.ok).toBe(false);
    expect(String(payload.error)).toContain("路径被拒绝");
  });

  test("deck_read 转发摘要", async () => {
    const tool = deckReadTool({
      ...context,
      sendEvent: (_sessionId, event) => {
        deckCommandBroker.resolve("session-deck", {
          request_id: event.payload.request_id,
          result: { deckId: "deck_1", title: "读回", revision: 3, slideCount: 2, slides: [] },
        });
      },
    });
    const result = await tool.execute("call-5", {});
    expect(parse(result)).toMatchObject({ ok: true, deckId: "deck_1", revision: 3, slideCount: 2 });
  });
});

describe("deck pptx export", () => {
  test("导出的 PPTX 能被 pptx-preview 侧解析器读回文字", async () => {
    const deck = createDeckDoc({ title: "导出验证" });
    const bytes = await exportDeckToPptx(deck);
    expect(bytes.length).toBeGreaterThan(1000);
    // ZIP 魔数 PK\x03\x04
    expect(bytes.subarray(0, 2).toString("utf8")).toBe("PK");
    const imported = importPptxToDeck(bytes, "导出验证.pptx");
    expect(imported.stats.slides).toBe(1);
    expect(imported.stats.elements).toBeGreaterThan(0);
    const slides = imported.deck.slides as Array<{ elements: Array<{ type: string; text?: string }> }>;
    const texts = slides[0]!.elements.filter((item) => item.type === "text").map((item) => item.text ?? "");
    expect(texts.join("\n")).toContain("导出验证");
  });

  test("表格与图表也进入导出包", async () => {
    const base = createDeckDoc({ title: "表格图表" });
    const deck = {
      ...base,
      slides: [
        {
          ...base.slides[0]!,
          elements: [
            ...base.slides[0]!.elements,
            {
              id: "el_table", type: "table" as const, x: 80, y: 400, width: 800, height: 200,
              rotation: 0, opacity: 1,
              rows: [["季度", "收入"], ["Q1", "12"]],
              fontSize: 16, color: "#111111", headerFill: "#0F766E", headerColor: "#FFFFFF",
              borderColor: "#D1D5DB", headerRow: true,
            },
            {
              id: "el_chart", type: "chart" as const, x: 80, y: 200, width: 800, height: 180,
              rotation: 0, opacity: 1, chartType: "bar" as const,
              labels: ["Q1", "Q2"],
              series: [{ name: "收入", values: [12, 18] }],
              colors: ["#0F766E"], showLegend: true,
            },
          ],
        },
      ],
    };
    const bytes = await exportDeckToPptx(deck);
    const imported = importPptxToDeck(bytes, "表格图表.pptx");
    const elements = (imported.deck.slides as Array<{ elements: Array<{ type: string }> }>)[0]!.elements;
    expect(elements.some((item) => item.type === "table")).toBe(true);
  });

  test("空演示被拒绝", async () => {
    await expect(exportDeckToPptx({ version: 1, title: "空", slides: [] })).rejects.toThrow(/至少需要一张/);
  });
});

describe("deck export tool", () => {
  test("落盘 .pptx 并返回路径与页数", async () => {
    const dir = tempDir();
    const deck = createDeckDoc({ title: "工具导出" });
    const tool = deckExportTool({
      ...context,
      cwd: dir,
      pathPolicy: new PathPolicy({ cwd: dir, roots: [dir] }),
      sendEvent: (_sessionId, event) => {
        deckCommandBroker.resolve("session-deck", {
          request_id: event.payload.request_id,
          result: { deck, suggestedName: "工具导出" },
        });
      },
    });
    const result = await tool.execute("call-6", {});
    const payload = parse(result);
    expect(payload.ok).toBe(true);
    expect(payload.slides).toBe(1);
    const target = String(payload.path);
    expect(target.endsWith(".pptx")).toBe(true);
    expect(fs.statSync(target).size).toBeGreaterThan(1000);
  });

  test("拒绝写到工作区外", async () => {
    const dir = tempDir();
    const outside = path.join(tempDir(), "outside.pptx");
    const deck = createDeckDoc({ title: "越界" });
    const tool = deckExportTool({
      ...context,
      cwd: dir,
      pathPolicy: new PathPolicy({ cwd: dir, roots: [dir] }),
      sendEvent: (_sessionId, event) => {
        deckCommandBroker.resolve("session-deck", {
          request_id: event.payload.request_id,
          result: { deck, suggestedName: "越界" },
        });
      },
    });
    const result = await tool.execute("call-7", { outputPath: outside });
    const payload = parse(result);
    expect(payload.ok).toBe(false);
    expect(fs.existsSync(outside)).toBe(false);
  });
});

describe("deck import tool", () => {
  test("导入工作区内的 PPTX 并把可编辑文档交给渲染端", async () => {
    const dir = tempDir();
    const deck = createDeckDoc({ title: "待导入" });
    const bytes = await exportDeckToPptx(deck);
    const filePath = path.join(dir, "待导入.pptx");
    fs.writeFileSync(filePath, bytes);
    let forwarded: Record<string, unknown> | null = null;
    const tool = deckImportTool({
      ...context,
      cwd: dir,
      pathPolicy: new PathPolicy({ cwd: dir, roots: [dir] }),
      sendEvent: (_sessionId, event) => {
        forwarded = event.payload.args as Record<string, unknown>;
        deckCommandBroker.resolve("session-deck", {
          request_id: event.payload.request_id,
          result: { deckId: "deck_imported", revision: 1 },
        });
      },
    });
    const result = await tool.execute("call-8", { filePath });
    const payload = parse(result);
    expect(payload.ok).toBe(true);
    expect(payload.stats).toMatchObject({ slides: 1 });
    expect(forwarded?.deck).toBeTruthy();
  });

  test("拒绝非 pptx 文件", async () => {
    const dir = tempDir();
    const filePath = path.join(dir, "note.txt");
    fs.writeFileSync(filePath, "hello");
    const tool = deckImportTool({
      ...context,
      cwd: dir,
      pathPolicy: new PathPolicy({ cwd: dir, roots: [dir] }),
    });
    const result = await tool.execute("call-9", { filePath });
    const payload = parse(result);
    expect(payload.ok).toBe(false);
    expect(String(payload.error)).toContain("只支持导入 .pptx");
  });
});
