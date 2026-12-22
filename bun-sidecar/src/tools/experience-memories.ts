/**
 * 创作经验记忆：把用户确认过的演示/画布经验自动带回下一次创作。
 *
 * 只读取分类为「工作流经验」的长期记忆，并跳过明确标注为另一创作面的条目；
 * 每个会话在同一文档上只注入一次，避免每次读取工具结果都重复消耗上下文。
 */
import { readMemories, type MemoryEntry } from "./memory";

export const EXPERIENCE_MEMORY_CATEGORY = "工作流经验";
export const EXPERIENCE_MEMORY_HINT = "以下是用户确认沉淀的创作经验，制作前参考；与本次要求冲突时以本次为准。";

const MAX_ITEMS = 5;
const MAX_CHARS = 240;
const MAX_INJECTED_KEYS = 500;
const injected = new Set<string>();

export type ExperienceMemorySurface = "deck" | "canvas";

export function selectExperienceMemories(
  entries: ReadonlyArray<Pick<MemoryEntry, "description" | "category" | "scope">>,
  surface: ExperienceMemorySurface,
  limit = MAX_ITEMS,
): string[] {
  const otherPrefix = surface === "deck" ? "[画布" : "[演示";
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of entries) {
    if (entry.category !== EXPERIENCE_MEMORY_CATEGORY) continue;
    if (entry.scope === "session") continue;
    const raw = typeof entry.description === "string" ? entry.description.trim() : "";
    if (!raw || raw.startsWith(otherPrefix)) continue;
    const text = raw.length > MAX_CHARS ? `${raw.slice(0, MAX_CHARS)}…` : raw;
    if (seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

export function attachExperienceMemories(
  payload: Record<string, unknown>,
  memories: readonly string[],
): Record<string, unknown> {
  if (memories.length === 0) return payload;
  return { ...payload, experienceMemories: [...memories], memoryHint: EXPERIENCE_MEMORY_HINT };
}

/** 同一会话（及同一文档）只注入一次；读取失败时不锁定，后续调用仍可重试。 */
export async function loadExperienceMemoriesOnce(
  sessionId: string,
  surface: ExperienceMemorySurface,
  scopeKey?: string,
): Promise<string[]> {
  const key = `${sessionId}:${surface}${scopeKey ? `:${scopeKey}` : ""}`;
  if (injected.has(key)) return [];
  try {
    const memories = await readMemories("all");
    injected.add(key);
    if (injected.size > MAX_INJECTED_KEYS) {
      const oldest = injected.values().next().value;
      if (oldest !== undefined) injected.delete(oldest);
    }
    return selectExperienceMemories(memories, surface);
  } catch {
    return [];
  }
}
