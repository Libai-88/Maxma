/**
 * 创作经验记忆：把用户确认过的演示/画布经验自动带回下一次创作。
 *
 * 记忆由三类组成：工作流经验、版式偏好、内容口径。筛选时保留创作面过滤，
 * 同一条经验以较新的版本为准；在总字符预算内尽量带入更多有效先验。
 */
import { memoryReceipt } from "./memory-receipt";
import { readMemories, type MemoryEntry } from "./memory";

export const EXPERIENCE_MEMORY_CATEGORIES = ["工作流经验", "版式偏好", "内容口径"] as const;
export type ExperienceMemoryCategory = (typeof EXPERIENCE_MEMORY_CATEGORIES)[number];
export const EXPERIENCE_MEMORY_CATEGORY = EXPERIENCE_MEMORY_CATEGORIES[0];
export const EXPERIENCE_MEMORY_HINT = "以下是用户确认沉淀的创作经验，制作前参考；与本次要求冲突时以本次为准。";

const MAX_MEMORY_CHARS = 1_200;
const MAX_ITEM_CHARS = 360;
const MAX_INJECTED_KEYS = 500;
const MAX_SELECTED_ITEMS = 20;
const injected = new Set<string>();

export function clearSessionExperienceMemories(sessionId: string): void {
  for (const key of injected) if (key === sessionId || key.startsWith(`${sessionId}:`)) injected.delete(key);
}

export type ExperienceMemorySurface = "deck" | "canvas";

type ExperienceMemoryCandidate = Pick<MemoryEntry, "description" | "category"> & {
  updatedAt?: string;
  scope?: MemoryEntry["scope"];
  rawLength?: number;
  id?: string;
  source?: string;
};

function surfaceOf(value: string): ExperienceMemorySurface | null {
  const match = value.match(/\[(演示|画布)(?:\s*·[^\]]*)?\]/);
  if (match?.[1] === "演示") return "deck";
  if (match?.[1] === "画布") return "canvas";
  return null;
}

function bodyOf(value: string): string {
  return value
    .replace(/\[(?:工作流经验|版式偏好|内容口径)\]\s*/g, "")
    .replace(/\[(?:演示|画布)(?:\s*·[^\]]*)?\]\s*/g, "")
    .trim();
}

function experienceKey(value: string, category: string): string {
  // 记忆写入时保留结论开头；较长的新版本通常会沿用开头，按结论前句合并即可。
  const normalized = bodyOf(value).toLowerCase().replace(/\s+/g, "");
  const stem = normalized.split(/[，。、“”‘’：:；;,.!?！？、()[\]{}]|并|且|但|同时|应该|需要/)[0] ?? "";
  return `${category}:${stem}`;
}

function isNewer(candidate: ExperienceMemoryCandidate, current: ExperienceMemoryCandidate): boolean {
  const candidateTime = candidate.updatedAt ?? "";
  const currentTime = current.updatedAt ?? "";
  if (candidateTime !== currentTime) return candidateTime > currentTime;
  return (candidate.rawLength ?? candidate.description.length) > (current.rawLength ?? current.description.length);
}

export function selectExperienceMemories(
  entries: ReadonlyArray<ExperienceMemoryCandidate>,
  surface: ExperienceMemorySurface,
  limit = MAX_SELECTED_ITEMS,
  maxChars = MAX_MEMORY_CHARS,
  onSelected?: (entry: ExperienceMemoryCandidate) => void,
): string[] {
  const selected = new Map<string, { entry: ExperienceMemoryCandidate; index: number }>();
  for (const [index, entry] of entries.entries()) {
    if (entry.scope === "session") continue;
    if (!EXPERIENCE_MEMORY_CATEGORIES.includes(entry.category as ExperienceMemoryCategory)) continue;
    if (surfaceOf(entry.description) === (surface === "deck" ? "canvas" : "deck")) continue;
    const raw = typeof entry.description === "string" ? entry.description.trim() : "";
    if (!raw) continue;
    const description = raw.length > MAX_ITEM_CHARS ? `${raw.slice(0, MAX_ITEM_CHARS)}…` : raw;
    const candidate = { ...entry, description, rawLength: raw.length };
    const key = experienceKey(raw, entry.category);
    const current = selected.get(key);
    if (!current || isNewer(candidate, current.entry)) selected.set(key, { entry: candidate, index: current?.index ?? index });
  }

  const ordered = [...selected.values()].sort((a, b) => a.index - b.index);
  const out: string[] = [];
  let chars = 0;
  for (const { entry } of ordered) {
    if (out.length >= Math.max(1, limit)) break;
    const nextChars = chars + entry.description.length + (out.length > 0 ? 1 : 0);
    if (nextChars > maxChars) continue;
    out.push(entry.description);
    onSelected?.(entry);
    chars = nextChars;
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

/** 同一会话与同一注入位置只注入一次；读取失败时不锁定，后续调用仍可重试。 */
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
    return selectExperienceMemories(memories, surface, MAX_SELECTED_ITEMS, MAX_MEMORY_CHARS, (entry) => {
      if (entry.id) memoryReceipt({ sessionId }, { ...entry, id: entry.id });
    });
  } catch {
    return [];
  }
}
