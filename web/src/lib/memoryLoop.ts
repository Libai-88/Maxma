/**
 * 把演示/画布 runbook 中沉淀的经验写入长期记忆，供下次创作自动带入。
 *
 * 经验按工作流、版式偏好、内容口径分类；相同结论会复用原 ID，更新版本覆盖旧内容，避免重复确认产生并列记忆。
 */
import { api } from '@/api'

export const EXPERIENCE_MEMORY_CATEGORIES = ['工作流经验', '版式偏好', '内容口径'] as const
export type ExperienceMemoryCategory = (typeof EXPERIENCE_MEMORY_CATEGORIES)[number]
export const EXPERIENCE_MEMORY_CATEGORY: ExperienceMemoryCategory = EXPERIENCE_MEMORY_CATEGORIES[0]

export type ExperienceSurface = 'deck' | 'canvas'

export interface SaveExperienceResult {
  added: number
  updated: number
  skipped: number
}

function surfaceLabel(surface: ExperienceSurface): string {
  return surface === 'deck' ? '演示' : '画布'
}

export function experienceMemoryKey(content: string, category: ExperienceMemoryCategory): string {
  const normalized = content
    .replace(/\[(?:工作流经验|版式偏好|内容口径)\]\s*/g, '')
    .replace(/\[(?:演示|画布)(?:\s*·[^\]]*)?\]\s*/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
  const stem = normalized.split(/[，。、“”‘’：:；;,.!?！？、()[\]{}]|并|且|但|同时|应该|需要/)[0] ?? ''
  return `${category}:${stem}`
}

export function experienceMemoryContent(
  surface: ExperienceSurface,
  title: string,
  lesson: string,
  category: ExperienceMemoryCategory = EXPERIENCE_MEMORY_CATEGORY,
): string {
  const cleanTitle = title.trim().slice(0, 40) || '未命名'
  const cleanLesson = lesson.trim().slice(0, 300)
  const categoryPrefix = category === EXPERIENCE_MEMORY_CATEGORY ? '' : `[${category}]`
  return `${categoryPrefix}[${surfaceLabel(surface)} · ${cleanTitle}] ${cleanLesson}`
}

export function missingExperienceMemories(
  lessons: readonly string[],
  surface: ExperienceSurface,
  title: string,
  existingContents: readonly string[],
  category: ExperienceMemoryCategory = EXPERIENCE_MEMORY_CATEGORY,
): string[] {
  const existing = new Set(existingContents.map((item) => item.trim()))
  const pending = new Map<string, string>()
  for (const lesson of lessons) {
    if (typeof lesson !== 'string' || !lesson.trim()) continue
    const content = experienceMemoryContent(surface, title, lesson, category)
    if (!content || existing.has(content)) continue
    const key = experienceMemoryKey(content, category)
    const previous = pending.get(key)
    if (!previous || content.length > previous.length) pending.set(key, content)
  }
  return [...pending.values()]
}

export async function saveExperienceMemories(
  surface: ExperienceSurface,
  title: string,
  lessons: readonly string[],
  category: ExperienceMemoryCategory = EXPERIENCE_MEMORY_CATEGORY,
): Promise<SaveExperienceResult> {
  const query = new URLSearchParams({ scope: 'persona', category })
  const existing = await api.request<Array<{ id?: string; content?: string; category?: string }>>(`/memory?${query.toString()}`)
  const existingItems = (Array.isArray(existing) ? existing : [])
    .filter((item) => typeof item?.id === 'string' && typeof item?.content === 'string')
    .map((item) => ({ id: item.id!, content: item.content!, category }))
  const pending = missingExperienceMemories(lessons, surface, title, existingItems.map((item) => item.content), category)
  let added = 0
  let updated = 0
  for (const content of pending) {
    const previous = existingItems.find((item) => experienceMemoryKey(item.content, category) === experienceMemoryKey(content, category))
    if (previous) {
      await api.request(`/memory/${encodeURIComponent(previous.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ scope: 'persona', category, content }),
      })
      updated += 1
    } else {
      await api.request('/memory', {
        method: 'POST',
        body: JSON.stringify({ scope: 'persona', category, content }),
      })
      added += 1
    }
  }
  const total = lessons.filter((lesson) => typeof lesson === 'string' && lesson.trim()).length
  return { added, updated, skipped: Math.max(0, total - added - updated) }
}
