/**
 * 把演示/画布 runbook 中沉淀的经验写入长期记忆，供下次创作自动带入。
 *
 * 只写人格层「工作流经验」分类，写入前按正文去重，避免重复确认产生多条相同经验。
 */
import { api } from '@/api'

export const EXPERIENCE_MEMORY_CATEGORY = '工作流经验'

export type ExperienceSurface = 'deck' | 'canvas'

export interface SaveExperienceResult {
  added: number
  skipped: number
}

function surfaceLabel(surface: ExperienceSurface): string {
  return surface === 'deck' ? '演示' : '画布'
}

export function experienceMemoryContent(surface: ExperienceSurface, title: string, lesson: string): string {
  const cleanTitle = title.trim().slice(0, 40) || '未命名'
  const cleanLesson = lesson.trim().slice(0, 300)
  return `[${surfaceLabel(surface)} · ${cleanTitle}] ${cleanLesson}`
}

export function missingExperienceMemories(
  lessons: readonly string[],
  surface: ExperienceSurface,
  title: string,
  existingContents: readonly string[],
): string[] {
  const existing = new Set(existingContents.map((item) => item.trim()))
  const seen = new Set<string>()
  const out: string[] = []
  for (const lesson of lessons) {
    if (typeof lesson !== 'string' || !lesson.trim()) continue
    const content = experienceMemoryContent(surface, title, lesson)
    if (!content || existing.has(content) || seen.has(content)) continue
    seen.add(content)
    out.push(content)
  }
  return out
}

export async function saveExperienceMemories(
  surface: ExperienceSurface,
  title: string,
  lessons: readonly string[],
): Promise<SaveExperienceResult> {
  const query = new URLSearchParams({ scope: 'persona', category: EXPERIENCE_MEMORY_CATEGORY })
  const existing = await api.request<Array<{ content?: string }>>(`/memory?${query.toString()}`)
  const existingContents = (Array.isArray(existing) ? existing : [])
    .map((item) => (typeof item?.content === 'string' ? item.content : ''))
    .filter(Boolean)
  const pending = missingExperienceMemories(lessons, surface, title, existingContents)
  let added = 0
  for (const content of pending) {
    await api.request('/memory', {
      method: 'POST',
      body: JSON.stringify({
        scope: 'persona',
        category: EXPERIENCE_MEMORY_CATEGORY,
        content,
      }),
    })
    added += 1
  }
  const total = lessons.filter((lesson) => typeof lesson === 'string' && lesson.trim()).length
  return { added, skipped: Math.max(0, total - added) }
}
