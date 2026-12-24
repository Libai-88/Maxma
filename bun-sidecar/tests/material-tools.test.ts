/** 会话材料库：跨面板复用的图片与文字，以及演示/画布按 materialId 引用图片。 */
import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { closeAgentStoreDbs, deleteMaterial, deleteSessionMaterials, getMaterial } from "../src/store/agent-store";
import {
  materialAddTool,
  materialGetTool,
  materialListTool,
  type MaterialToolContext,
} from "../src/tools/material";
import { deckApplyTool, deckCreateTool, type DeckToolContext } from "../src/tools/deck";
import { canvasApplyTool } from "../src/tools/canvas";
import { deckCommandBroker } from "../src/tools/deck-broker";
import { canvasCommandBroker } from "../src/tools/canvas-broker";
import { exportDeckToPptx } from "../src/tools/deck-pptx";
import { importPptxToDeck } from "../src/tools/deck-import";
import { PathPolicy } from "../src/kernel/path-policy";
import { buildPiCustomTools } from "../src/kernel/tools";

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const tempDirs: string[] = [];
const originalDb = process.env.MAXMA_AGENT_STORE_DB;

afterEach(() => {
  closeAgentStoreDbs();
  if (originalDb === undefined) delete process.env.MAXMA_AGENT_STORE_DB;
  else process.env.MAXMA_AGENT_STORE_DB = originalDb;
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function freshWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-material-"));
  tempDirs.push(dir);
  closeAgentStoreDbs();
  process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "agent-store.db");
  return dir;
}

function workspaceContext(dir: string, sessionId = "session-material"): MaterialToolContext {
  return { sessionId, cwd: dir, pathPolicy: new PathPolicy({ cwd: dir, roots: [dir] }) };
}

function parse(result: { content: unknown[] }): Record<string, unknown> {
  return JSON.parse((result.content[0] as { text: string }).text);
}

function writePng(dir: string, name = "示意图.png"): string {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(PNG_BASE64, "base64"));
  return file;
}

describe("material_add / list / get", () => {
  test("存一段文字：列表只给索引，按 id 取正文", async () => {
    const dir = freshWorkspace();
    const ctx = workspaceContext(dir);
    const added = parse(await materialAddTool(ctx).execute("c1", {
      text: "复购贡献增长 12%，主要来自老客复购。\n第二行。",
      title: "复购结论",
      summary: "季度复盘的关键数据",
      source: "https://example.test/report",
    }));
    expect(added.ok).toBe(true);
    const material = added.material as Record<string, unknown>;
    expect(material.kind).toBe("text");
    expect(material.title).toBe("复购结论");
    expect(material.source).toBe("https://example.test/report");
    expect(material.id).toStartWith("mat_");
    // 新增回执不回正文：正文靠 material_get 取。
    expect(material.content).toBeUndefined();

    const list = parse(await materialListTool(ctx).execute("c2", {}));
    expect(list).toMatchObject({ ok: true, count: 1 });
    const rows = list.materials as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({ id: material.id, kind: "text", title: "复购结论" });
    expect(rows[0]).not.toHaveProperty("content");

    const got = parse(await materialGetTool(ctx).execute("c3", { id: material.id }));
    expect((got.material as Record<string, unknown>).content).toContain("复购贡献增长 12%");
  });

  test("文字材料缺标题时用正文首行，超长正文截断并标注", async () => {
    const dir = freshWorkspace();
    const ctx = workspaceContext(dir);
    const long = `第一行就是标题\n${"内容".repeat(2500)}`;
    const added = parse(await materialAddTool(ctx).execute("c1", { text: long }));
    const material = added.material as Record<string, unknown>;
    expect(material.title).toBe("第一行就是标题");

    const got = parse(await materialGetTool(ctx).execute("c2", { id: material.id }));
    const detail = got.material as Record<string, unknown>;
    expect(detail.truncated).toBe(true);
    expect(String(detail.content).length).toBe(4_000);
    expect(detail.totalChars).toBe(long.length);
  });

  test("存工作区图片：kind=image，取内容只回元数据不回 base64", async () => {
    const dir = freshWorkspace();
    const ctx = workspaceContext(dir);
    const imagePath = writePng(dir, "deck-assets/示意图.png");
    const added = parse(await materialAddTool(ctx).execute("c1", { path: imagePath, summary: "架构示意图" }));
    const material = added.material as Record<string, unknown>;
    expect(material.kind).toBe("image");
    expect(material.title).toBe("示意图.png");
    expect(material.source).toBe(imagePath);

    const got = parse(await materialGetTool(ctx).execute("c2", { id: material.id }));
    const detail = got.material as Record<string, unknown>;
    expect(detail.kind).toBe("image");
    expect(detail.content).toBeUndefined();
    expect(String(detail.note)).toContain("materialId");
  });

  test("存工作区文本文件：标题用文件名，正文是文件内容", async () => {
    const dir = freshWorkspace();
    const ctx = workspaceContext(dir);
    const file = path.join(dir, "notes.md");
    fs.writeFileSync(file, "# 会议纪要\n决定下周复盘。\r\n");
    const added = parse(await materialAddTool(ctx).execute("c1", { path: file }));
    const material = added.material as Record<string, unknown>;
    expect(material.kind).toBe("text");
    expect(material.title).toBe("notes.md");

    const got = parse(await materialGetTool(ctx).execute("c2", { id: material.id }));
    expect(String((got.material as Record<string, unknown>).content)).toContain("决定下周复盘。");
    expect(String((got.material as Record<string, unknown>).content)).not.toContain("\r");
  });

  test("缺 path 与 text 时明确报错", async () => {
    const dir = freshWorkspace();
    const result = parse(await materialAddTool(workspaceContext(dir)).execute("c1", { title: "空的" }));
    expect(result.ok).toBe(false);
    expect(String(result.error)).toContain("path");
  });

  test("二进制文件当文本拒收，工作区外的路径被拒绝", async () => {
    const dir = freshWorkspace();
    const ctx = workspaceContext(dir);
    const binary = path.join(dir, "blob.bin");
    fs.writeFileSync(binary, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]));
    const rejected = parse(await materialAddTool(ctx).execute("c1", { path: binary }));
    expect(rejected.ok).toBe(false);
    expect(String(rejected.error)).toContain("二进制");

    const outside = path.join(os.tmpdir(), "maxma-outside.txt");
    const denied = parse(await materialAddTool(ctx).execute("c2", { path: outside }));
    expect(denied.ok).toBe(false);
    expect(String(denied.error)).toContain("材料路径被拒绝");
  });

  test("材料不跨会话：别的会话按 id 既取不到也不列出", async () => {
    const dir = freshWorkspace();
    const added = parse(await materialAddTool(workspaceContext(dir, "session-a")).execute("c1", { text: "只属于 A" }));
    const id = String((added.material as Record<string, unknown>).id);
    const other = workspaceContext(dir, "session-b");
    expect(parse(await materialGetTool(other).execute("c2", { id })).ok).toBe(false);
    expect(parse(await materialListTool(other).execute("c3", {})).count).toBe(0);
  });

  test("列表支持 kind 过滤与 limit", async () => {
    const dir = freshWorkspace();
    const ctx = workspaceContext(dir);
    await materialAddTool(ctx).execute("c1", { text: "第一条" });
    await materialAddTool(ctx).execute("c2", { text: "第二条" });
    await materialAddTool(ctx).execute("c3", { path: writePng(dir) });
    expect(parse(await materialListTool(ctx).execute("c4", { kind: "image" })).count).toBe(1);
    expect(parse(await materialListTool(ctx).execute("c5", { kind: "text", limit: 1 })).count).toBe(1);
    expect(parse(await materialListTool(ctx).execute("c6", {})).count).toBe(3);
  });

  test("material_get 缺 id / 未知 id 都报错", async () => {
    const dir = freshWorkspace();
    const ctx = workspaceContext(dir);
    expect(String(parse(await materialGetTool(ctx).execute("c1", {})).error)).toContain("缺少 id");
    expect(String(parse(await materialGetTool(ctx).execute("c2", { id: "mat_nope" })).error)).toContain("材料不存在");
  });

  test("材料删除按会话隔离，会话删除会清理全部材料", async () => {
    const dir = freshWorkspace();
    const first = parse(await materialAddTool(workspaceContext(dir, "session-a")).execute("c1", { text: "第一份" }));
    const second = parse(await materialAddTool(workspaceContext(dir, "session-a")).execute("c2", { text: "第二份" }));
    const other = parse(await materialAddTool(workspaceContext(dir, "session-b")).execute("c3", { text: "另一会话" }));
    const firstId = String((first.material as Record<string, unknown>).id);
    const secondId = String((second.material as Record<string, unknown>).id);
    const otherId = String((other.material as Record<string, unknown>).id);

    expect(deleteMaterial(firstId, "session-b")).toBe(false);
    expect(getMaterial(firstId, "session-a")).not.toBeNull();
    expect(deleteMaterial(firstId, "session-a")).toBe(true);
    expect(getMaterial(firstId, "session-a")).toBeNull();
    expect(deleteSessionMaterials("session-a")).toBe(1);
    expect(getMaterial(secondId, "session-a")).toBeNull();
    expect(getMaterial(otherId, "session-b")).not.toBeNull();
  });

  test("materialId 只有当前会话的图片材料能用", async () => {
    const dir = freshWorkspace();
    const added = parse(await materialAddTool(workspaceContext(dir, "session-a")).execute("c1", { path: writePng(dir) }));
    const id = String((added.material as Record<string, unknown>).id);
    const sent: Record<string, unknown>[] = [];
    const other: DeckToolContext = {
      sessionId: "session-b",
      cwd: dir,
      pathPolicy: new PathPolicy({ cwd: dir, roots: [dir] }),
      sendEvent: (_sid, event) => {
        const args = event.payload.args as { operations?: Record<string, unknown>[] };
        sent.push(...(args.operations ?? []));
        deckCommandBroker.resolve("session-b", { request_id: event.payload.request_id, result: { changed: true, revision: 1 } });
      },
    };
    const result = parse(await deckApplyTool(other).execute("c2", {
      operations: [{ op: "add_image", materialId: id }],
    }));
    expect(result.ok).toBe(false);
    expect(String(result.error)).toContain("不属于当前会话");
    expect(sent).toHaveLength(0);
  });
});

describe("演示与画布按 materialId 引用图片", () => {
  test("deck_apply add_image 解析图片并保留 materialId", async () => {
    const dir = freshWorkspace();
    const ctx = workspaceContext(dir);
    const added = parse(await materialAddTool(ctx).execute("c1", { path: writePng(dir) }));
    const id = String((added.material as Record<string, unknown>).id);

    let sent: Record<string, unknown>[] = [];
    const deckContext: DeckToolContext = {
      ...ctx,
      sendEvent: (_sid, event) => {
        const args = event.payload.args as { operations?: Record<string, unknown>[] };
        sent = args.operations ?? [];
        deckCommandBroker.resolve(ctx.sessionId, {
          request_id: event.payload.request_id,
          result: { changed: true, revision: 1, addedElementIds: ["el_1"] },
        });
      },
    };
    const result = parse(await deckApplyTool(deckContext).execute("c2", {
      operations: [{ op: "add_image", materialId: id, x: 80, y: 160 }],
    }));
    expect(result).toMatchObject({ ok: true, changed: true });
    expect(sent[0]?.op).toBe("add_element");
    const element = sent[0]?.element as Record<string, unknown>;
    expect(element.src).toBe(`material://${id}`);
    expect(JSON.stringify(element)).not.toContain("data:image/");
    expect(element.alt).toBe("示意图.png");
    expect(element.materialId).toBe(id);
  });

  test("deck_create 的种子页 image.materialId 解析并保留材料引用", async () => {
    const dir = freshWorkspace();
    const ctx = workspaceContext(dir);
    const added = parse(await materialAddTool(ctx).execute("c1", { path: writePng(dir) }));
    const id = String((added.material as Record<string, unknown>).id);

    let sentSlides: Record<string, unknown>[] = [];
    const deckContext: DeckToolContext = {
      ...ctx,
      sendEvent: (_sid, event) => {
        const args = event.payload.args as { slides?: Record<string, unknown>[] };
        sentSlides = args.slides ?? [];
        deckCommandBroker.resolve(ctx.sessionId, {
          request_id: event.payload.request_id,
          result: { deckId: "deck_1", title: "图文", revision: 0 },
        });
      },
    };
    const result = parse(await deckCreateTool(deckContext).execute("c2", {
      title: "图文",
      slides: [{ layout: "image-right", title: "架构", image: { materialId: id } }],
    }));
    expect(result.ok).toBe(true);
    const image = sentSlides[0]?.image as Record<string, unknown>;
    expect(image.src).toBe(`material://${id}`);
    expect(JSON.stringify(image)).not.toContain("data:image/");
    expect(image.materialId).toBe(id);
  });

  test("canvas_apply add_image 解析图片并保留 materialId", async () => {
    const dir = freshWorkspace();
    const ctx = workspaceContext(dir);
    const added = parse(await materialAddTool(ctx).execute("c1", { path: writePng(dir, "cover.png") }));
    const id = String((added.material as Record<string, unknown>).id);

    let sent: Record<string, unknown>[] = [];
    const canvasContext = {
      ...ctx,
      sendEvent: (_sid: string, event: { type: string; payload: Record<string, unknown> }) => {
        const args = event.payload.args as { operations?: Record<string, unknown>[] };
        sent = args.operations ?? [];
        canvasCommandBroker.resolve(ctx.sessionId, {
          request_id: event.payload.request_id,
          result: { changed: true, addedIds: ["el_1"] },
        });
      },
    };
    const result = parse(await canvasApplyTool(canvasContext).execute("c2", {
      operations: [{ op: "add_image", materialId: id, x: 40, y: 40, width: 320, height: 200 }],
    }));
    expect(result.ok).toBe(true);
    expect(sent[0]?.dataUrl).toBe(`data:image/png;base64,${PNG_BASE64}`);
    expect(sent[0]?.fileName).toBe("cover.png");
    expect(sent[0]?.materialId).toBe(id);
  });

  test("PPTX 导出临时解析材料图片且不改写 DeckDoc", async () => {
    const dir = freshWorkspace();
    const ctx = workspaceContext(dir);
    const added = parse(await materialAddTool(ctx).execute("c1", { path: writePng(dir, "export.png") }));
    const id = String((added.material as Record<string, unknown>).id);
    const deck = {
      version: 1,
      title: "材料导出",
      aspect: "16:9",
      slides: [{
        id: "slide_1",
        background: "#0F172A",
        elements: [{
          id: "image_1",
          type: "image",
          x: 80,
          y: 80,
          width: 320,
          height: 240,
          src: `material://${id}`,
          materialId: id,
          fit: "contain",
        }],
      }],
    };
    const before = JSON.stringify(deck);
    const bytes = await exportDeckToPptx(deck, ctx.sessionId);
    expect(bytes.subarray(0, 2).toString("utf8")).toBe("PK");
    const imported = importPptxToDeck(bytes, "材料导出.pptx");
    const elements = (imported.deck.slides[0] as { elements: Array<{ type: string; src?: string }> }).elements;
    const image = elements.find((item) => item.type === "image");
    expect(image?.src).toMatch(/^data:image\/png;base64,/);
    expect(JSON.stringify(deck)).toBe(before);
    expect(JSON.stringify(deck)).not.toContain("data:image/");
  });

  test("文字材料不能当图片引用", async () => {
    const dir = freshWorkspace();
    const ctx = workspaceContext(dir);
    const added = parse(await materialAddTool(ctx).execute("c1", { text: "不是图片" }));
    const id = String((added.material as Record<string, unknown>).id);
    const result = parse(await deckApplyTool({ ...ctx, sendEvent: () => {} }).execute("c2", {
      operations: [{ op: "add_image", materialId: id }],
    }));
    expect(result.ok).toBe(false);
    expect(String(result.error)).toContain("文字材料");
  });
});

describe("材料工具的装配", () => {
  test("有会话上下文时注册，并按需（deferred）暴露", () => {
    const withSession = buildPiCustomTools(process.cwd(), [], workspaceContext(freshWorkspace()));
    const names = withSession.map((tool) => tool.name);
    for (const name of ["material_add", "material_list", "material_get"]) {
      expect(names).toContain(name);
    }
    const material = withSession.find((tool) => tool.name === "material_add");
    expect(material?.exposure).toBe("deferred");
    const withoutSession = buildPiCustomTools(process.cwd(), []).map((tool) => tool.name);
    expect(withoutSession).not.toContain("material_add");
  });
});
