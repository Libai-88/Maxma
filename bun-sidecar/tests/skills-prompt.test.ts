/**
 * tests/skills-prompt.test.ts — 技能目录紧凑渲染（成本审计 Task#37）。
 *
 * 背景：Pi 原生技能目录是 5 行 XML/条（含绝对 location 重复），随包 20 个技能 =
 * 4,923 字符/轮。`compactSkillCatalog` 改成「根目录一行 + 技能一行」，能力不删；
 * 本文件锁住三件事：所有可见技能都在、路径可还原、长描述按上限截断且顺序稳定。
 */
import { describe, expect, test } from "bun:test";
import * as os from "node:os";
import * as path from "node:path";

import {
  MAX_CATALOG_DESCRIPTION_CHARS,
  SKILL_CATALOG_SECTION,
  compactSkillCatalog,
  createSkillCatalogExtension,
  type CatalogSkill,
} from "../src/kernel/skills-prompt";

const ROOT_A = path.join(path.resolve(os.tmpdir(), "maxma-skill-catalog-test"), "bundle", ".maxma", "skills");
const ROOT_B = path.join(path.resolve(os.tmpdir(), "maxma-skill-catalog-test"), "home", ".agents", "skills");

function skill(name: string, description: string, root = ROOT_A): CatalogSkill {
  return { name, description, filePath: path.join(root, name, "SKILL.md") };
}

describe("compactSkillCatalog", () => {
  test("按根目录分组、一条技能一行，标准路径不重复写 location", () => {
    const text = compactSkillCatalog([
      skill("deck", "在做演示文稿时使用。"),
      skill("canvas", "做海报时必读。"),
      skill("nature-writing", "Draft Nature-style sections.", ROOT_B),
    ])!;
    expect(text).toContain("## 技能目录");
    expect(text).toContain(`根目录 ${ROOT_A}：`);
    expect(text).toContain(`根目录 ${ROOT_B}：`);
    expect(text).toContain("- canvas：做海报时必读。");
    expect(text).toContain("- deck：在做演示文稿时使用。");
    expect(text).toContain("- nature-writing：Draft Nature-style sections.");
    // 标准位置（<根>/<名字>/SKILL.md）不再逐条铺绝对路径，这是省字符的主要来源
    expect(text).not.toContain("<location>");
    expect(text).not.toContain(path.join(ROOT_A, "deck", "SKILL.md"));
    // 组内按名字排序，跨次渲染稳定（提示词前缀缓存友好）
    expect(text.indexOf("- canvas：")).toBeLessThan(text.indexOf("- deck："));
  });

  test("非标准嵌套的技能单列相对路径，保证仍然读得到", () => {
    const text = compactSkillCatalog([
      { name: "nested", description: "嵌套技能。", filePath: path.join(ROOT_A, "pack", "nested", "SKILL.md") },
    ], { roots: [ROOT_A] })!;
    expect(text).toContain(`根目录 ${ROOT_A}：`);
    expect(text).toContain("- nested：嵌套技能。（文件：pack/nested/SKILL.md）");
  });

  test("超长描述按上限在从句边界截断并标省略号；可见技能一条不丢", () => {
    const long = "第一句话说明用途，".repeat(40);
    const text = compactSkillCatalog([skill("verbose", long)])!;
    const line = text.split("\n").find((l) => l.startsWith("- verbose："))!;
    const shown = line.slice("- verbose：".length);
    expect(shown.endsWith("…")).toBe(true);
    expect(shown.length).toBeLessThanOrEqual(MAX_CATALOG_DESCRIPTION_CHARS + 1);
    // 边界截断：保留到某个「，」为止（分隔符本身不进目录），不出现半截句子
    expect(shown.endsWith("用途…")).toBe(true);
    expect(shown.slice(0, -1).endsWith("用途")).toBe(true);
  });

  test("短描述原样保留；空白折叠成单空格", () => {
    const text = compactSkillCatalog([skill("short", "  做  某事的\n技能。 ")])!;
    expect(text).toContain("- short：做 某事的 技能。");
  });

  test("disableModelInvocation 的技能不进目录；无可见技能返回 null", () => {
    expect(compactSkillCatalog([{ ...skill("hidden", "不展示。"), disableModelInvocation: true }])).toBeNull();
    expect(compactSkillCatalog([])).toBeNull();
    const text = compactSkillCatalog([
      skill("shown", "展示。"),
      { ...skill("hidden", "不展示。"), disableModelInvocation: true },
    ])!;
    expect(text).toContain("- shown：展示。");
    expect(text).not.toContain("hidden");
  });

  test("同名技能只保留一条（多层目录冲突时取先到者）", () => {
    const text = compactSkillCatalog([
      skill("dup", "第一条。"),
      skill("dup", "第二条。", ROOT_B),
    ])!;
    expect(text).toContain("- dup：第一条。");
    expect(text).not.toContain("- dup：第二条。");
  });
});

describe("createSkillCatalogExtension", () => {
  test("before_agent_start：把 skills 清空并写入紧凑 section；无技能时不动提示词", () => {
    let handler: ((event: unknown) => void) | undefined;
    const ext = createSkillCatalogExtension();
    expect(ext.hidden).toBe(true);
    ext.factory({
      on: (name: string, fn: (event: unknown) => void) => {
        if (name === "before_agent_start") handler = fn;
        return () => {};
      },
    } as never);
    expect(typeof handler).toBe("function");

    const withSkills = {
      systemPromptOptions: {
        skills: [skill("deck", "做演示文稿。")],
        sections: {},
      },
    };
    handler!(withSkills);
    expect(withSkills.systemPromptOptions.skills).toEqual([]);
    expect(withSkills.systemPromptOptions.sections[SKILL_CATALOG_SECTION]).toContain("- deck：做演示文稿。");

    const withoutSkills = { systemPromptOptions: { skills: [], sections: {} } };
    handler!(withoutSkills);
    expect(withoutSkills.systemPromptOptions.sections).toEqual({});
  });
});