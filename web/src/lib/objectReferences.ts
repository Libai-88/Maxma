import type { ObjectReference, ToolReceipt } from '@/types/objectReferences'

function stringIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim())
    : []
}

function firstString(data: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = data[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

export function parseToolReceipt(toolData: Record<string, unknown> | undefined, runId?: unknown): ToolReceipt | undefined {
  const data = toolData ?? {}
  const receivedRunId = typeof runId === 'string' && runId.trim()
    ? runId.trim()
    : firstString(data, 'runId', 'run_id')
  const researchId = firstString(data, 'researchId', 'research_id')
  const materialValues = data.materialIds ?? data.material_ids
  const objectValues = data.objectIds ?? data.object_ids
  const summaryValues = data.objectSummaries ?? data.object_summaries
  const summaries = Array.isArray(summaryValues) ? summaryValues : []
  const summaryById = new Map<string, Record<string, unknown>>()
  for (const raw of summaries) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const summary = raw as Record<string, unknown>
    const id = firstString(summary, 'id', 'objectId', 'object_id')
    if (id) summaryById.set(id, summary)
  }
  const references: ObjectReference[] = []
  const seen = new Set<string>()
  for (const [kind, ids] of [
    ['material', stringIds(materialValues)],
    ['object', [...stringIds(objectValues), ...summaryById.keys()]],
  ] as const) {
    for (const id of ids) {
      const key = `${kind}:${id}`
      if (seen.has(key)) continue
      seen.add(key)
      references.push({ kind, id, ...(summaryById.has(id) ? { summary: summaryById.get(id) } : {}) })
    }
  }
  if (!receivedRunId && !researchId && references.length === 0) return undefined
  return { ...(receivedRunId ? { runId: receivedRunId } : {}), ...(researchId ? { researchId } : {}), references }
}
