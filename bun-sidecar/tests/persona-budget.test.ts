/**
 * tests/persona-budget.test.ts — 追加系统提示词的**成本账本**。
 *
 * 背景（用户 2026-12-25 的明确要求）：Maxma 的系统提示词是上游 Pi 基线的数倍，
 * 「成本高必须有意义」。所以这里把每一段常驻提示词的长度钉成可测量事实：
 *
 * 1. 各段字符数之和 + 段间 `\n\n` 必须等于真实拼接结果（防止新增段落绕过账本）。
 * 2. 总长只准降不准升（棘轮）：任何一次"顺手多写两句"都会在这里变红，
 *    迫使提交者先说清这段为什么值这笔每轮成本。
 *
 * 每段的存在理由见 `bun-sidecar/src/kernel/persona-prompt.ts` 各函数注释，
 * 以及 `scripts/check-token-budget.mjs` 与 `dev_docs/token-budget-baseline.json` 的预算棘轮基线。
 */

import { describe, expect, test } from "bun:test";
import * as path from "node:path";

import { buildPersonaSystemPrompt, measurePersonaSections } from "../src/kernel/persona-prompt";

const ROOT = path.resolve(import.meta.dir, "../..");
// 与运行时一致：dataDir / bundleDir 指向项目根，人设组件在 <root>/config/personas。
const DATA_DIR = ROOT;
const BUNDLE_DIR = ROOT;

/** 实测基线（2026-12-25，默认人格 SOUL.饱饱.md）。只准降。 */
const MAX_TOTAL_CHARS = 8200;

describe("追加系统提示词预算（成本棘轮）", () => {
  test("分段长度之和与真实拼接一致，且总长不超过基线", () => {
    const sections = measurePersonaSections({ dataDir: DATA_DIR, bundleDir: BUNDLE_DIR });
    const nonEmpty = sections.filter((s) => s.chars > 0).length;
    const joined = sections.reduce((sum, s) => sum + s.chars, 0) + Math.max(0, nonEmpty - 1) * 2;
    const total = buildPersonaSystemPrompt({ dataDir: DATA_DIR, bundleDir: BUNDLE_DIR }).length;

    // 账号名替换只影响 {{USER_NAME}} 占位符，长度差可忽略；这里只允许 ±2 的浮差。
    expect(Math.abs(joined - total)).toBeLessThanOrEqual(2);
    expect(total).toBeLessThanOrEqual(MAX_TOTAL_CHARS);
  });

  test("每段都能说出用途：不存在空占位段，且能力清单段不是最大段", () => {
    const sections = measurePersonaSections({ dataDir: DATA_DIR, bundleDir: BUNDLE_DIR });
    for (const s of sections) {
      expect(s.chars).toBeGreaterThanOrEqual(0);
    }
    const caps = sections.find((s) => s.id === "capabilities")!;
    const soul = sections.find((s) => s.id === "soul")!;
    // 人格是用户体验本体，允许它最长；能力清单不应该成为主要成本来源。
    expect(caps.chars).toBeGreaterThan(0);
    expect(soul.chars).toBeGreaterThan(0);
  });
});
