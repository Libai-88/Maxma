/** 无面板通路：面板不在线时演示工具仍能建/改/导出，结果落到会话快照并按 revision 单调写入。 */
import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { runDeckHeadless } from "../src/deck/headless";
import {
  closeAgentStoreDbs,
  loadSessionDeck,
  saveDeckSnapshot,
} from "../src/store/agent-store";
import { deckCommandBroker } from "../src/tools/deck-broker";
import { deckCreateTool, deckExportTool, deckReadTool, type DeckToolContext } from "../src/tools/deck";

const tempDirs: string[] = [];
const originalDb = process.env.MAXMA_AGENT_STORE_DB;

function freshStore(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-store-"));
  tempDirs.push(dir);
  closeAgentStoreDbs();
  process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "agent-store.db");
  return dir;
}

afterEach(() => {
  closeAgentStoreDbs();
  if (originalDb === undefined) delete process.env.MAXMA_AGENT_STORE_DB;
  else process.env.MAXMA_AGENT_STORE_DB = originalDb;
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function events(): { list: Array<{ type: string; payload: Record<string, unknown> }>; send: DeckToolContext["sendEvent"] } {
  const list: Array<{ type: string; payload: Record<string, unknown> }> = [];
  return { list, send: (_sessionId, event) => { list.push(event); } };
}

function parse(result: { content: unknown[] }): Record<string, unknown> {
  return JSON.parse((result.content[0] as { text: string }).text);
}

/** 让 broker 认定这个会话没有面板（等价于一次真实超时，不真等 20 秒）。 */
async function markPanelAbsent(sessionId: string): Promise<void> {
  await deckCommandBroker.request(sessionId, "read", {}, () => {}, 1);
}

describe("共享规则在 Bun（无 DOM）里可用", () => {
  test("建文稿 → 体检 → 预检都能算出结果", async () => {
    freshStore();
    const reply = await runDeckHeadless(
      { sessionId: "s-rules", sendEvent: () => {} },
      "create",
      { title: "季度复盘", slides: [{ layout: "bullets", title: "结论", bullets: ["一", "二"] }] },
    );
    expect(reply.ok).toBe(true);
    const result = reply.result as Record<string, unknown>;
    expect(result.deckId).toBeString();
    expect(result.designReview).toMatchObject({ verdict: expect.any(String) });
  });
});

describe("无面板通路的读写与快照", () => {
  test("create 落快照，read 读回同一份文稿", async () => {
    freshStore();
    const ctx = { sessionId: "s-a", sendEvent: () => {} };
    await runDeckHeadless(ctx, "create", { title: "季度复盘" });
    const stored = loadSessionDeck("s-a");
    expect(stored?.deck.title).toBe("季度复盘");

    const read = await runDeckHeadless(ctx, "read", {});
    expect(read.ok).toBe(true);
    const result = read.result as Record<string, unknown>;
    expect(result.title).toBe("季度复盘");
    expect(result.slideCount).toBe(1);
    expect(result.runbook).toMatchObject({ stage: expect.any(String) });
  });

  test("apply 修改页面并广播 deck_project_patch，快照 revision 递增", async () => {
    freshStore();
    const ctx = { sessionId: "s-b", sendEvent: () => {} };
    const create = await runDeckHeadless(ctx, "create", { title: "方案" });
    const created = create.result as Record<string, unknown>;

    const collected: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const recording = { sessionId: "s-b", sendEvent: (_sessionId: string, event: { type: string; payload: Record<string, unknown> }) => { collected.push(event); } };
    const applied = await runDeckHeadless(recording, "apply", {
      operations: [
        { op: "set_mode", mode: "fast" },
        { op: "add_slide", layout: "bullets", title: "第二页", bullets: ["要点"] },
      ],
      baseRevision: created.revision,
    });
    expect(applied.ok).toBe(true);
    const result = applied.result as Record<string, unknown>;
    expect(result.changed).toBe(true);
    expect(result.addedSlideIds).toHaveLength(1);
    expect(result.revision).toBe(1);
    expect(loadSessionDeck("s-b")?.revision).toBe(1);

    const patch = collected.find((event) => event.type === "deck_project_patch");
    expect(patch).toBeTruthy();
    expect((patch?.payload.deck as { revision?: number }).revision).toBe(1);
  });

  test("闸门在无面板时同样生效：未确认大纲不许加页", async () => {
    freshStore();
    const ctx = { sessionId: "s-c", sendEvent: () => {} };
    await runDeckHeadless(ctx, "create", { title: "闸门" });
    const applied = await runDeckHeadless(ctx, "apply", {
      operations: [{ op: "add_slide", layout: "bullets", title: "偷跑", bullets: ["x"] }],
    });
    expect(applied.ok).toBe(false);
    expect(applied.error).toContain("大纲");
    expect(loadSessionDeck("s-c")?.deck.slides).toHaveLength(1);
  });

  test("add_icon 与 render 需要浏览器画布：无面板时明确报错", async () => {
    freshStore();
    const ctx = { sessionId: "s-d", sendEvent: () => {} };
    await runDeckHeadless(ctx, "create", { title: "图标" });
    await runDeckHeadless(ctx, "apply", { operations: [{ op: "set_mode", mode: "fast" }] });
    const slideId = ((loadSessionDeck("s-d")?.deck.slides as Array<{ id: string }>) ?? [])[0]!.id;
    const icon = await runDeckHeadless(ctx, "apply", {
      operations: [{ op: "add_icon", slideId, icon: "rocket" }],
    });
    expect(icon.ok).toBe(false);
    expect(icon.error).toContain("画布");

    const render = await runDeckHeadless(ctx, "render", { indexes: [0] });
    expect(render.ok).toBe(false);
    expect(render.error).toContain("面板");
  });

  test("旧 revision 的快照写入被丢弃", () => {
    freshStore();
    const deck = {
      id: "deck_1",
      title: "新版本",
      revision: 3,
      updatedAt: Date.now(),
      slides: [],
    };
    expect(saveDeckSnapshot("s-e", deck).saved).toBe(true);
    const stale = saveDeckSnapshot("s-e", { ...deck, revision: 2, title: "旧版本" });
    expect(stale).toMatchObject({ saved: false, reason: "stale_revision" });
    expect(loadSessionDeck("s-e")?.deck.title).toBe("新版本");
  });

  test("research-only updates are revisioned and replayed findings are idempotent", async () => {
    freshStore();
    const context = { sessionId: "r13-headless", sendEvent() {} };
    const first = await runDeckHeadless(context, "create", { title: "Canonical" });
    expect(first).toMatchObject({ ok: true, result: { revision: 0 } });
    const operation = { op: "add_research", findings: [{ kind: "fact", question: "Q", finding: "Evidence", source: "用户提供", materialIds: ["mat_test"], researchId: "research:a", runId: "chat:a" }] };
    expect(await runDeckHeadless(context, "apply", { baseRevision: 0, operations: [operation] })).toMatchObject({ ok: true, result: { revision: 1, changed: true } });
    expect(await runDeckHeadless(context, "apply", { baseRevision: 1, operations: [operation] })).toMatchObject({ ok: true, result: { revision: 1, changed: false } });
    expect(await runDeckHeadless(context, "apply", { baseRevision: 0, operations: [operation] })).toMatchObject({ ok: false });
    const stored = loadSessionDeck(context.sessionId)!;
    expect(saveDeckSnapshot(context.sessionId, { ...stored.deck, revision: 99, title: "Old client mirror" }).saved).toBe(true);
    expect(await runDeckHeadless(context, "read", {})).toMatchObject({ ok: true, result: { title: "Canonical", revision: 1 } });
    expect(await runDeckHeadless(context, "create", { title: "Replacement" })).toMatchObject({ ok: true, result: { title: "Replacement", revision: 2 } });
  });

  test("没有快照时 read 报明确错误，而不是返回空文稿", async () => {
    freshStore();
    const reply = await runDeckHeadless({ sessionId: "s-empty", sendEvent: () => {} }, "read", {});
    expect(reply.ok).toBe(false);
    expect(reply.error).toContain("还没有演示文稿");
  });
});

describe("工具层在无面板时不再干等超时", () => {
  test("deck_create / deck_read 走无面板通路并成功", async () => {
    freshStore();
    const sessionId = "s-tool-1";
    await markPanelAbsent(sessionId);
    const emitted = events();
    const context: DeckToolContext = { sessionId, cwd: process.cwd(), sendEvent: emitted.send };
    const started = Date.now();
    const created = await deckCreateTool(context).execute("c1", { title: "无面板" });
    expect(parse(created)).toMatchObject({ ok: true, title: "无面板" });
    const read = await deckReadTool(context).execute("c2", {});
    expect(parse(read)).toMatchObject({ ok: true, title: "无面板" });
    // 冷却期直接走快照通路，不该再等 20 秒超时。
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(emitted.list.some((event) => event.type === "deck_project_patch")).toBe(true);
  });

  test("deck_read visual=true 在没有面板时降级为 visualWarning", async () => {
    freshStore();
    const sessionId = "s-tool-2";
    await markPanelAbsent(sessionId);
    const context: DeckToolContext = { sessionId, cwd: process.cwd(), sendEvent: () => {} };
    await deckCreateTool(context).execute("c1", { title: "视觉" });
    const read = await deckReadTool(context).execute("c2", { visual: true });
    const parsed = parse(read);
    expect(parsed.ok).toBe(true);
    expect(parsed.visualWarning).toBeString();
    expect(parsed.slideCount).toBe(1);
  });

  test("deck_export 在无面板时用快照走完预检并写出 pptx", async () => {
    freshStore();
    const dir = freshStore();
    const sessionId = "s-tool-3";
    await markPanelAbsent(sessionId);
    const context: DeckToolContext = { sessionId, cwd: dir, sendEvent: () => {} };
    await deckCreateTool(context).execute("c1", { title: "导出" });
    const mode = await runDeckHeadless(context, "apply", { operations: [{ op: "set_mode", mode: "fast" }] });
    expect(mode).toMatchObject({ ok: true, result: { revision: 1 } });
    const exported = await deckExportTool(context).execute("c2", {});
    const parsed = parse(exported);
    expect(parsed.ok).toBe(true);
    expect(parsed.bytes).toBeNumber();
    expect(fs.existsSync(String(parsed.path))).toBe(true);
  });
});
