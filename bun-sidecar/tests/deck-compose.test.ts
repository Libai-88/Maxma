import { expect, test } from "bun:test";
import { unzipSync, strFromU8 } from "fflate";
import { deckComposeTools } from "../src/tools/deck-compose";
import { exportDeckToPptx } from "../src/tools/deck-pptx";
import type { DeckDoc } from "../../web/src/types/deck";

test("候选预览不写文稿，定点返修后只提交一次并保留实际预览范围", async () => {
  const actions: string[] = [];
  let saved: DeckDoc | undefined;
  const [prepare, finish] = deckComposeTools({ sessionId: "compose-tools-test", sendEvent() {} }, async (action, args) => {
    actions.push(action);
    if (action === "compose-preview") return { base: ["sample", 2, 3], rendered: [1], images: [] };
    expect(args.base).toEqual(["sample", 2, 3]);
    saved = args.deck as DeckDoc;
    return { deckId: saved.id, revision: saved.revision };
  });
  const read = (result: { content: unknown[] }) => JSON.parse((result.content[0] as { text: string }).text);
  expect(prepare!.approval).toBe("read");
  expect(finish!.approval).toBe("write");
  const preview = read(await prepare!.execute("prepare", {
    title: "项目复盘", audience: "业务负责人", objective: "决定续期",
    pages: [{ title: "项目复盘", kind: "cover" }, { title: "延后审批", bullets: ["等待业务确认"] }],
  }));
  expect(preview.ok).toBe(true);
  expect(preview.renderedPages).toEqual([1]);
  expect(saved).toBeUndefined();
  const receipt = read(await finish!.execute("finish", {
    candidateId: preview.candidateId, replacements: [{ pageNumber: 2, page: { title: "先完成试点审批" } }],
  }));
  expect(receipt).toMatchObject({ ok: true, renderedPages: [1], suppliedForReview: [] });
  expect(read(await finish!.execute("repeat", { candidateId: preview.candidateId })).ok).toBe(false);
  expect(actions).toEqual(["compose-preview", "compose-preview", "compose-publish"]);
  const bytes = await exportDeckToPptx(saved);
  expect(strFromU8(unzipSync(bytes)["ppt/slides/slide2.xml"]!)).toContain("先完成试点审批");
});
