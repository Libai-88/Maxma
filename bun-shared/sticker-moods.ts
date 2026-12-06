/**
 * bun-shared/sticker-moods.ts — 情绪词 → 六桶的**唯一映射表**。
 *
 * ## 为什么单独成文件（而不是放进 dsh-meme/memes.ts）
 *
 * `memes.ts` 依赖 `bun:sqlite` 与 `node:path`，浏览器端无法 import；
 * 而这份映射表同时被三处消费：
 *   - 内核注入提示词（`persona-prompt.ts`）
 *   - 前端渲染 `[表情: 情绪]`（`web/src/utils/stickerUtils.ts`）
 *   - 图库构建（`bun-backend/src/stickers/build.ts`）
 *
 * 曾经它是**两份各写各的副本**：kernel 侧 `TAG_ALIASES` 15 个词、
 * 前端 `EMOTION_MAP` 30 个词。新增一个情绪词要改两处，漏一处就静默失配
 * （前端认得「哈哈」，kernel 不认）。所以抽到这个零依赖模块，两边都从这里读。
 *
 * 本文件必须保持**零依赖**：只有类型与纯函数，不 import 任何 node:/bun: 模块。
 */

/** 图库的六个分类桶。与 `memes.ts` 的 `MOODS` 键集一致（测试对账）。 */
export type MoodName = "happy" | "angry" | "sad" | "shy" | "confused" | "daily";

/**
 * 情绪词 → 桶。
 *
 * 收录原则：模型可能自然写出的中文情绪词都收进来，让 `[表情: xxx]` 尽量命中；
 * 未收录的词会走「按 caption/keywords 模糊匹配」，命中率低得多。
 * 同义词一律收敛到六桶之一——不新增桶，因为图库只有六类图。
 */
export const EMOTION_TAG_ALIASES: Readonly<Record<string, MoodName>> = {
  // happy
  开心: "happy", 高兴: "happy", 哈哈: "happy", 嘻嘻: "happy", 真好: "happy",
  得意: "happy", 厉害吧: "happy", 棒: "happy",
  爱心: "happy", 爱你: "happy", 想你: "happy", 喜欢: "happy", 亲: "happy",
  撒娇: "happy", 好不好嘛: "happy", 人家: "happy",
  // angry
  生气: "angry", 气死: "angry", 哼: "angry",
  // sad
  委屈: "sad", 难过: "sad", 伤心: "sad", 呜呜: "sad", 哭: "sad",
  悲伤: "sad", 泪: "sad",
  // shy
  害羞: "shy", 不好意思: "shy", 羞: "shy",
  // confused
  尴尬: "confused", 无语: "confused", 晕: "confused", 服了: "confused",
  惊讶: "confused", 真的吗: "confused", 哇: "confused", 天哪: "confused",
  困惑: "confused",
  // daily
  日常: "daily",
};

/** 六个桶的中文说明，用于注入提示词时让模型知道每桶大致装什么。 */
export const MOOD_LABELS: Readonly<Record<MoodName, string>> = {
  happy: "开心/喜欢/撒娇/得意",
  angry: "生气",
  sad: "难过/委屈/无语",
  shy: "害羞",
  confused: "困惑/惊讶/尴尬",
  daily: "日常/睡觉/上班/早上好",
};

export const MOOD_NAMES: readonly MoodName[] = ["happy", "angry", "sad", "shy", "confused", "daily"];

/**
 * 把任意情绪词归一到六桶。
 *
 * 已是桶名（英文）时原样返回；未知中文词归 `daily`——不丢图，仍可用真实
 * tag/caption 搜到。这与 `memes.ts` 里 `legacyTagForCategory` 的语义一致，
 * 后者现在改为委托本函数，不再维护第二份表。
 */
export function moodForWord(word: string | null | undefined): MoodName {
  const t = String(word ?? "").trim().toLowerCase();
  if (!t) return "daily";
  if ((MOOD_NAMES as readonly string[]).includes(t)) return t as MoodName;
  return EMOTION_TAG_ALIASES[t] ?? "daily";
}
