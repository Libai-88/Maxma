/**
 * tests/sticker-moods.test.ts — 情绪词映射表必须单一来源且与图库桶对齐。
 *
 * 背景：这张表曾经是两份各写各的副本——
 *   kernel 侧 `TAG_ALIASES` 15 个词，前端 `EMOTION_MAP` 30 个词。
 * 新增一个情绪词要改两处，漏一处就静默失配（前端认得「哈哈」，kernel 不认）。
 * 现在统一到 `bun-shared/sticker-moods.ts`，本文件守住三件事：
 *   1. 只有一份表（kernel 与前端都从这里读，不再有本地副本）；
 *   2. 映射目标必须是图库真实存在的桶（否则模型写的词会落到空池）；
 *   3. 别名收敛语义稳定（未知词归 daily，不丢图）。
 */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

import {
  EMOTION_TAG_ALIASES,
  MOOD_LABELS,
  MOOD_NAMES,
  moodForWord,
} from "../../bun-shared/sticker-moods";
import { MOODS } from "../../bun-shared/dsh-meme/memes";

const REPO = path.resolve(import.meta.dir, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), "utf8");

describe("情绪词映射表", () => {
  test("六个桶与图库 MOODS 的键集完全一致", () => {
    expect([...MOOD_NAMES].sort()).toEqual(Object.keys(MOODS).sort());
    // 每个桶都有中文说明，注入提示词时不会出现空标签
    for (const m of MOOD_NAMES) expect(MOOD_LABELS[m]).toBeTruthy();
  });

  test("所有别名都指向真实存在的桶", () => {
    for (const [word, mood] of Object.entries(EMOTION_TAG_ALIASES)) {
      expect(MOOD_NAMES).toContain(mood);
      // 空字符串键会让「包含匹配」命中任意文本，必须拒绝
      expect(word.trim()).toBe(word);
      expect(word.length).toBeGreaterThan(0);
    }
  });

  test("未知词归 daily，英文桶名原样返回", () => {
    expect(moodForWord("开心")).toBe("happy");
    expect(moodForWord("撒娇")).toBe("happy");
    expect(moodForWord("委屈")).toBe("sad");
    expect(moodForWord("happy")).toBe("happy");
    expect(moodForWord("unknown-word-xyz")).toBe("daily");
    expect(moodForWord("")).toBe("daily");
    expect(moodForWord(null)).toBe("daily");
  });

  /**
   * 这条是本次改动的回归锁：前端**必须**保留镜像副本（layer-isolation 禁止它
   * import bun-shared/），但副本内容必须与共享表逐项一致。曾经两份各写各的
   * （kernel 15 词 / 前端 30 词），新增词漏改一处就静默失配。
   */
  test("前端镜像表与共享表逐项一致", () => {
    const frontend = read("web/src/utils/stickerUtils.ts");
    // 前端不许 import bun-shared（跨层纪律），必须是本地镜像。
    // 只查真实 import 语句：注释里提到路径是允许的。
    expect(frontend).not.toMatch(/from\s+["'][^"']*bun-shared/);

    const m = frontend.match(/const EMOTION_TAG_ALIASES[^=]*=\s*\{([\s\S]*?)\n\}/);
    expect(m, "前端找不到 EMOTION_TAG_ALIASES 镜像表").not.toBeNull();
    const mirror: Record<string, string> = {};
    for (const [, word, mood] of m![1]!.matchAll(/([^\s:,'"]+)\s*:\s*'([a-z]+)'/g)) {
      mirror[word!] = mood!;
    }

    // 双向比对：前端不多、不少、不指向不同的桶
    expect(Object.keys(mirror).sort()).toEqual(Object.keys(EMOTION_TAG_ALIASES).sort());
    for (const [word, mood] of Object.entries(EMOTION_TAG_ALIASES)) {
      expect(mirror[word]).toBe(mood);
    }
  });

  test("kernel 侧不再保留本地副本", () => {
    const memes = read("bun-shared/dsh-meme/memes.ts");
    expect(memes).not.toContain("const TAG_ALIASES");
    expect(memes).toContain('from "../sticker-moods"');
  });

  test("共享模块保持零 node/bun 依赖（浏览器端也要能 import）", () => {
    const src = read("bun-shared/sticker-moods.ts");
    // 只允许 import type 或相对引用；出现 bun:/node: 就会让前端构建失败
    expect(src).not.toMatch(/from\s+["'](?:bun|node):/);
    expect(src).not.toMatch(/require\(/);
  });
});
