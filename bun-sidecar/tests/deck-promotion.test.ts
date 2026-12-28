import { afterAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deckComposeTools } from "../src/tools/deck-compose";
import { addMaterial, closeAgentStoreDbs } from "../src/store/agent-store";
import type { DeckDoc } from "../../web/src/types/deck";
import { deckDeliveryCheck } from "../../web/src/lib/deckComposition";

const oldDb = process.env.MAXMA_AGENT_STORE_DB;
const scratch = mkdtempSync(join(tmpdir(), "maxma-promotion-test-"));
afterAll(() => {
  closeAgentStoreDbs();
  if (oldDb === undefined) delete process.env.MAXMA_AGENT_STORE_DB; else process.env.MAXMA_AGENT_STORE_DB = oldDb;
});

test("a later ordinary presentation does not inherit the promotion profile", async () => {
  const [prepare] = deckComposeTools({
    sessionId: "ordinary-deck",
    sendEvent() {},
    getSessionMessages: () => [
      { role: "user", content: "制作学校宣传PPT" },
      { role: "user", content: "做一份关于防范虚假宣传的PPT" },
    ],
  }, async (_action, args) => {
    expect(args.deck).toBeDefined();
    expect((args.deck as DeckDoc).promotion).toBeUndefined();
    return { rendered: [1, 2], images: [] };
  });
  const proposal = await prepare!.execute("prepare", {
    title: "防范虚假宣传", audience: "新成员", objective: "讲清判断规则",
    pages: [{ title: "识别夸大的承诺" }, { title: "对照原始资料" }],
  });
  expect(JSON.parse((proposal.content[0] as { text: string }).text).ok).toBe(true);
});

test("promotion stays a candidate until the actual repaired pages pass the preview", async () => {
  process.env.MAXMA_AGENT_STORE_DB = join(scratch, "promotion.db");
  const sessionId = "promotion-test";
  const header = Buffer.alloc(24);
  header.writeUInt32BE(0x89504e47, 0);
  header.writeUInt32BE(0x49484452, 12);
  header.writeUInt32BE(1600, 16);
  header.writeUInt32BE(900, 20);
  const material = (title: string, key: string) => addMaterial({ sessionId, title, kind: "image",
    source: "https://example.org/" + key, content: "data:image/png;base64," + Buffer.concat([header, Buffer.from(key)]).toString("base64") });
  const cover = material("武昌工科学院校门", "gate");
  const library = material("南湖图书馆外观", "library");
  let render = 0;
  let saved: DeckDoc | undefined;
  const [prepare, finish] = deckComposeTools({ sessionId, sendEvent() {},
    getSessionMessages: () => [{ role: "user", content: [{ type: "text", text: "做一个PPT宣传武昌工科学院" }] }] }, async (action, args) => {
    if (args.assetIds) return { profiles: Object.fromEntries((args.assetIds as string[]).map((id) => [id, { coverage: 100 }])) };
    if (action === "compose-preview") {
      render++;
      return { base: ["prior", 1, 3], rendered: [1, 2, 3, 4], blank: render === 2 ? [2] : [], images: [] };
    }
    expect(args.base).toEqual(["prior", 1, 3]);
    saved = args.deck as DeckDoc;
    return { deckId: saved.id, revision: saved.revision };
  });
  const read = (result: { content: unknown[] }) => JSON.parse((result.content[0] as { text: string }).text);
  const page = (title: string) => ({ title, kind: "image", design: { layout: "editorial", subject: "南湖图书馆", topic: "南湖图书馆" },
    image: { caption: "图书馆外观", materialId: library.id } });
  const initial = read(await prepare!.execute("prepare", { title: "校园宣传", audience: "来访者", objective: "认识校园",
    pages: [
      { title: "武昌工科学院", design: { layout: "poster", subject: "武昌工科学院校门" }, image: { materialId: cover.id, caption: "武昌工科学院校门" } },
      page("科研成果"), { title: "参访三站", design: { layout: "milestones", topic: "参访三站" }, bullets: ["校门｜报到", "展厅｜看展", "图书馆｜阅读"] },
      { title: "预约参访", design: { layout: "statement" }, bullets: ["从校门开始"] },
    ] }));
  expect(initial.blockers.some(({ code }: { code: string }) => code === "PROMOTION_DESIGN")).toBe(true);
  expect(initial.profile).toBe("promotion");
  const request = { candidateId: initial.candidateId, replacements: [{ pageNumber: 2, page: page("走进南湖图书馆") }] };
  const blank = read(await finish!.execute("revision", request));
  expect(blank).toMatchObject({ ok: false, blankPages: [2] });
  expect(saved).toBeUndefined();
  const repaired = read(await finish!.execute("revision", request));
  expect(repaired).toMatchObject({ ok: true, renderedPages: [1, 2, 3, 4] });
  expect(saved?.promotionCoverage).toEqual(["南湖图书馆", "参访三站"]);
  expect(saved?.slides[1]?.promotionDesign).toMatchObject({ materialId: library.id });
  expect(saved?.slides[0]?.elements.find(({ role }) => role === "photo-credit")).toMatchObject({ text: "武昌工科学院校门" });
  const stale = structuredClone(saved!);
  stale.promotionCoverage = ["南湖图书馆", "未落到正文的办学特色"];
  expect(deckDeliveryCheck(stale).blockers.some(({ message }) => message.includes("覆盖") || message.includes("主题"))).toBe(true);
});
