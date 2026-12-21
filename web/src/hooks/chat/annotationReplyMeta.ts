import type { AnnotationMessageMeta } from '@/context/annotations'
import type { ChatTurn } from '@/types'

const FILE_TOOLS = new Set(['edit_office_file', 'write_office_file', 'write', 'edit', 'write_file'])

/** 从本轮工具事件提取批注回复摘要：调用过的工具名与涉及文件。 */
export function annotationReplyMeta(events: ChatTurn['events']): AnnotationMessageMeta | undefined {
  const tools = new Set<string>()
  const files = new Set<string>()
  for (const event of events) {
    if (event.kind !== 'tool') continue
    tools.add(event.name)
    if (!FILE_TOOLS.has(event.name)) continue
    try {
      const input = JSON.parse(event.input) as Record<string, unknown>
      const pathValue = input.path ?? input.file_path
      if (typeof pathValue === 'string' && pathValue.trim()) files.add(pathValue.trim())
    } catch { /* 参数不是 JSON 时只保留工具名 */ }
  }
  const cleanTools = [...tools].filter(Boolean).slice(0, 12)
  const cleanFiles = [...files].slice(0, 12)
  if (cleanTools.length === 0 && cleanFiles.length === 0) return undefined
  return {
    ...(cleanTools.length > 0 ? { tools: cleanTools } : {}),
    ...(cleanFiles.length > 0 ? { files: cleanFiles } : {}),
  }
}
