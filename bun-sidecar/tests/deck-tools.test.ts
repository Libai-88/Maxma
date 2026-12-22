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

  test("预检阻断时导出失败且不写文件", async () => {
    const dir = tempDir();
    const deck = createDeckDoc({ title: "阻断导出" });
    const tool = deckExportTool({
      ...context,
      cwd: dir,
      pathPolicy: new PathPolicy({ cwd: dir, roots: [dir] }),
      sendEvent: (_sessionId, event) => {
        deckCommandBroker.resolve("session-deck", {
          request_id: event.payload.request_id,
          result: {
            deck,
            suggestedName: "阻断导出",
            preflight: {
              blockers: [{ code: "TEXT_OVERFLOW", slideIndex: 0, message: "标题超出文本框" }],
              blockerCount: 1,
              warningCount: 2,
            },
            designReview: { score: 40, verdict: "needs-work", issues: [] },
          },
        });
      },
    });
    const result = await tool.execute("call-8", {});
    const payload = parse(result);
    expect(payload.ok).toBe(false);
    expect(String(payload.error)).toContain("预检未通过");
    expect(String(payload.error)).toContain("第 1 页");
    expect(String(payload.error)).toContain("标题超出文本框");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test("成功导出保留预检提醒数与设计体检", async () => {
    const dir = tempDir();
    const deck = createDeckDoc({ title: "工具导出" });
    const tool = deckExportTool({
      ...context,
      cwd: dir,
      pathPolicy: new PathPolicy({ cwd: dir, roots: [dir] }),
      sendEvent: (_sessionId, event) => {
        deckCommandBroker.resolve("session-deck", {
          request_id: event.payload.request_id,
          result: {
            deck,
            suggestedName: "工具导出",
            preflight: { blockers: [], blockerCount: 0, warningCount: 2 },
            designReview: { score: 88, verdict: "good", issues: [] },
          },
        });
      },
    });
    const payload = parse(await tool.execute("call-9", {}));
    expect(payload.ok).toBe(true);
    expect(payload.warnings).toBe(2);
    expect(payload.designReview).toMatchObject({ score: 88, verdict: "good" });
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

describe("deck runbook apply gates", () => {
  test("approve_outline 会询问用户并只在确认后转发", async () => {
    const { resolveUserAnswer } = await import("../src/tools/ask-user");
    let applied: unknown = null;
    let asked = "";
    const tool = deckApplyTool({
      ...context,
      sendEvent: (_sessionId, event) => {
        if (event.type === "ask_user") {
          asked = String(event.payload.question ?? "");
          queueMicrotask(() => resolveUserAnswer(String(event.payload.interaction_id), "按大纲开始制作"));
          return;
        }
        if (event.type !== "deck_command") return;
        if (event.payload.action === "read") {
          deckCommandBroker.resolve("session-deck", {
            request_id: event.payload.request_id,
            result: {
              runbook: {
                plan: [
                  { layout: "cover", title: "季度复盘", point: "Q3 结论" },
                  { layout: "stats", title: "关键数字", point: "复购增长 12%" },
                ],
                researchCount: 2,
                skipped: [],
              },
            },
          });
          return;
        }
        applied = event.payload.args;
        deckCommandBroker.resolve("session-deck", {
          request_id: event.payload.request_id,
          result: { deckId: "deck_1", revision: 1 },
        });
      },
    });
    const result = await tool.execute("call-w1", { operations: [{ op: "approve_outline" }] });
    const payload = parse(result);
    expect(payload.ok).toBe(true);
    expect(asked).toContain("季度复盘");
    expect(JSON.stringify(applied)).toContain("approve_outline");
  });

  test("未记录研究时 approve_outline 直接拒绝，不打扰用户", async () => {
    let asked = false;
    const tool = deckApplyTool({
      ...context,
      sendEvent: (_sessionId, event) => {
        if (event.type === "ask_user") {
          asked = true;
          return;
        }
        if (event.type !== "deck_command") return;
        deckCommandBroker.resolve("session-deck", {
          request_id: event.payload.request_id,
          result: {
            runbook: {
              plan: [{ title: "封面", point: "主题" }],
              researchCount: 0,
              skipped: [],
            },
          },
        });
      },
    });
    const result = await tool.execute("call-w2", { operations: [{ op: "approve_outline" }] });
    const payload = parse(result);
    expect(payload.ok).toBe(false);
    expect(String(payload.error)).toContain("还没有记录研究");
    expect(asked).toBe(false);
  });
});

describe("deck read visual review", () => {
  test("visual=true 时把渲染图作为 image 内容块返回", async () => {
    const tool = deckReadTool({
      ...context,
      sendEvent: (_sessionId, event) => {
        if (event.payload.action === "read") {
          deckCommandBroker.resolve("session-deck", {
            request_id: event.payload.request_id,
            result: { deckId: "deck_1", slideCount: 2, slides: [{ index: 0, slideId: "s1", title: "封面" }] },
          });
          return;
        }
        if (event.payload.action === "render") {
          deckCommandBroker.resolve("session-deck", {
            request_id: event.payload.request_id,
            result: {
              slides: [{ index: 0, slideId: "s1", title: "封面", dataUrl: "data:image/png;base64,AAAA" }],
            },
          });
        }
      },
    });
    const result = await tool.execute("call-v", { visual: true, slides: [1] });
    expect(result.content).toHaveLength(2);
    expect(result.content[0]?.type).toBe("text");
    expect(result.content[1]).toEqual({ type: "image", data: "AAAA", mimeType: "image/png" });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('"renderedSlides":[0]');
  });
});

describe("deck assets tool", () => {
  test("图标检索走渲染端桥并返回候选", async () => {
    const { deckAssetsTool } = await import("../src/tools/deck-assets");
    const tool = deckAssetsTool({
      ...context,
      sendEvent: (_sessionId, event) => {
        deckCommandBroker.resolve("session-deck", {
          request_id: event.payload.request_id,
          result: { icons: [{ name: "trending-up", zh: ["增长"] }] },
        });
      },
    });
    const result = await tool.execute("call-a", { kind: "icon", query: "增长" });
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.ok).toBe(true);
    expect(payload.icons[0].name).toBe("trending-up");
  });

  test("图片检索下载到工作区并返回 imagePath 与许可", async () => {
    const { deckAssetsTool, parseCommonsPages } = await import("../src/tools/deck-assets");
    const dir = tempDir();
    const payload = {
      query: {
        pages: {
          "1": {
            title: "File:Team meeting.jpg",
            imageinfo: [{
              thumburl: "https://example.test/team.jpg",
              descriptionurl: "https://commons.example.test/File:Team_meeting.jpg",
              mime: "image/jpeg",
              extmetadata: {
                Artist: { value: "<a href=\"#\">Alice</a>" },
                LicenseShortName: { value: "CC BY-SA 4.0" },
              },
            }],
          },
        },
      },
    };
    const parsed = parseCommonsPages(payload);
    expect(parsed[0]).toMatchObject({ title: "Team meeting.jpg", attribution: "Alice", license: "CC BY-SA 4.0" });
    const fetchImpl = (async (input: unknown) => {
      const url = String(input);
      if (url.includes("commons.wikimedia.org/w/api.php")) {
        return new Response(JSON.stringify(payload), { status: 200 });
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    }) as unknown as typeof fetch;
    const tool = deckAssetsTool({
      ...context,
      cwd: dir,
      pathPolicy: new PathPolicy({ cwd: dir, roots: [dir] }),
      fetchImpl,
    });
    const result = await tool.execute("call-b", { kind: "image", query: "team meeting", count: 1 });
    const meta = JSON.parse((result.content[0] as { text: string }).text);
    expect(meta.ok).toBe(true);
    expect(meta.images).toHaveLength(1);
    expect(String(meta.images[0].imagePath).startsWith(dir)).toBe(true);
    expect(fs.existsSync(meta.images[0].imagePath)).toBe(true);
    expect(result.content.some((block) => block.type === "image")).toBe(true);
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
