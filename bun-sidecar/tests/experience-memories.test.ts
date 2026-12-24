import { describe, expect, test } from "bun:test";

import {
  EXPERIENCE_MEMORY_CATEGORY,
  EXPERIENCE_MEMORY_HINT,
  attachExperienceMemories,
  selectExperienceMemories,
} from "../src/tools/experience-memories";

const entry = (
  description: string,
  overrides: Partial<{ category: string; scope: "persona" | "project" | "session"; updatedAt: string }> = {},
) => ({
  description,
  category: EXPERIENCE_MEMORY_CATEGORY,
  scope: "persona" as const,
  ...overrides,
});

describe("创作经验记忆筛选", () => {
  test("保留三类经验，按创作面隔离并忽略会话层与其他分类", () => {
    const entries = [
      entry("偏好：少用装饰线条", { category: "preference" }),
      entry("[演示 · 周报] 第一页先给结论"),
      entry("[演示 · 周报] 标题使用高对比度", { category: "版式偏好" }),
      entry("[画布 · 海报] 标题留白充足", { category: "内容口径" }),
      entry("[演示 · 会话] 临时结论", { scope: "session" }),
    ];
    expect(selectExperienceMemories(entries, "deck")).toEqual([
      "[演示 · 周报] 第一页先给结论",
      "[演示 · 周报] 标题使用高对比度",
    ]);
    expect(selectExperienceMemories(entries, "canvas")).toEqual(["[画布 · 海报] 标题留白充足"]);
  });

  test("没有创作面前缀的经验对演示与画布都可用", () => {
    const entries = [entry("先给用户看结构再逐页展开")];
    expect(selectExperienceMemories(entries, "deck")).toEqual(["先给用户看结构再逐页展开"]);
    expect(selectExperienceMemories(entries, "canvas")).toEqual(["先给用户看结构再逐页展开"]);
  });

  test("去重、单条截断并遵守总字符预算", () => {
    const long = `[演示 · 长文] ${"细".repeat(420)}`;
    const entries = [
      entry(long),
      entry(long),
      ...Array.from({ length: 8 }, (_, index) => entry(`[演示 · 经验${index}] 要点 ${index}`)),
    ];
    const selected = selectExperienceMemories(entries, "deck");
    expect(selected).toHaveLength(9);
    expect(selected[0]?.endsWith("…")).toBe(true);
    expect(selected[0]!.length).toBeLessThanOrEqual(361);
    expect(selected.join("\n").length).toBeLessThanOrEqual(1_200);
    expect(new Set(selected).size).toBe(selected.length);
  });

  test("同一经验 key 只保留更新后的版本", () => {
    const selected = selectExperienceMemories([
      entry("[演示 · 周报] 标题先给结论", { category: "版式偏好", updatedAt: "2025-01-01T00:00:00.000Z" }),
      entry("[演示 · 周报] 标题先给结论并补充关键数字", { category: "版式偏好", updatedAt: "2025-01-02T00:00:00.000Z" }),
    ], "deck");
    expect(selected).toEqual(["[演示 · 周报] 标题先给结论并补充关键数字"]);
  });

  test("空输入与空正文不注入任何字段", () => {
    expect(selectExperienceMemories([], "canvas")).toEqual([]);
    expect(selectExperienceMemories([entry("   ")], "deck")).toEqual([]);
    const payload = { ok: true };
    expect(attachExperienceMemories(payload, [])).toBe(payload);
  });

  test("有经验时附带列表与提示", () => {
    expect(attachExperienceMemories({ ok: true }, ["[演示 · 周报] 结论先行"])).toEqual({
      ok: true,
      experienceMemories: ["[演示 · 周报] 结论先行"],
      memoryHint: EXPERIENCE_MEMORY_HINT,
    });
  });
});
