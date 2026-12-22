import { describe, expect, test } from "bun:test";

import { deckTemplatesTool } from "../src/tools/deck";

describe("deck_templates 工具", () => {
  test("返回三套模板包与许可证信息", async () => {
    const tool = deckTemplatesTool();
    const result = await tool.execute("t", {});
    const payload = JSON.parse((result as { content: Array<{ text: string }> }).content[0]!.text) as {
      ok: boolean;
      source: string;
      license: string;
      packs: Array<{ id: string; pageCount: number; pages: Array<{ index: number; layout: string; name: string; role: string }> }>;
    };
    expect(payload.ok).toBe(true);
    expect(payload.source).toBe("hugohe3/ppt-master");
    expect(payload.license).toBe("MIT");
    expect(payload.packs.map((pack) => pack.id)).toEqual([
      "report_core",
      "presentation_core",
      "presentation_core_43",
    ]);
    for (const pack of payload.packs) {
      expect(pack.pages.map((page) => page.index)).toEqual(pack.pages.map((_page, index) => index));
    }
  });

  test("每套模板的页数与版式清单一致", async () => {
    const tool = deckTemplatesTool();
    const result = await tool.execute("t", {});
    const payload = JSON.parse((result as { content: Array<{ text: string }> }).content[0]!.text) as {
      packs: Array<{ id: string; pageCount: number; pages: Array<{ layout: string; name: string; role: string }> }>;
    };
    const expected: Record<string, number> = {
      report_core: 13,
      presentation_core: 20,
      presentation_core_43: 16,
    };
    for (const pack of payload.packs) {
      expect(pack.pageCount).toBe(expected[pack.id]!);
      expect(pack.pages).toHaveLength(pack.pageCount);
      expect(pack.pages.every((page) => page.layout.length > 0 && page.name.length > 0)).toBe(true);
    }
  });

  test("每套模板都能找到封面页", async () => {
    const tool = deckTemplatesTool();
    const result = await tool.execute("t", {});
    const payload = JSON.parse((result as { content: Array<{ text: string }> }).content[0]!.text) as {
      packs: Array<{ id: string; pages: Array<{ layout: string; role: string }> }>;
    };
    for (const pack of payload.packs) {
      expect(pack.pages.some((page) => page.role === "cover")).toBe(true);
    }
  });

  test("工具是只读审批，不需要确认", () => {
    expect(deckTemplatesTool().approval).toBe("read");
  });
});
