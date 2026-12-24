import type { ChatTurn } from '@/types'
import type { ObjectReference } from '@/types/objectReferences'
import { parseToolReceipt } from './objectReferences'

export interface TaskRunReceipt {
  runId?: string
  researchId?: string
  references: ObjectReference[]
}

export function taskRunReceiptsFromTurns(turns: ChatTurn[]): TaskRunReceipt[] {
  const receipts = new Map<string, TaskRunReceipt>()
  for (const turn of turns) {
    for (const event of turn.events) {
      if (event.kind !== 'tool') continue
      const receipt = event.receipt ?? parseToolReceipt(event.toolData)
      if (!receipt) continue
      const key = receipt.runId ?? `${turn.id}:${event.callId ?? event.name}`
      const references = receipt.references.map(({ kind, id }) => ({ kind, id }))
      const existing = receipts.get(key)
      if (existing) {
        existing.references = mergeReferences(existing.references, references)
        if (!existing.researchId && receipt.researchId) existing.researchId = receipt.researchId
      } else {
        receipts.set(key, {
          ...(receipt.runId ? { runId: receipt.runId } : {}),
          ...(receipt.researchId ? { researchId: receipt.researchId } : {}),
          references,
        })
      }
    }
  }
  return [...receipts.values()]
}

function mergeReferences(current: ObjectReference[], incoming: ObjectReference[]): ObjectReference[] {
  const references = new Map<string, ObjectReference>()
  for (const reference of [...current, ...incoming]) {
    const key = `${reference.kind}:${reference.id}`
    const existing = references.get(key)
    references.set(key, existing?.summary || !reference.summary
      ? existing ?? reference
      : reference)
  }
  return [...references.values()]
}

export function taskRunReceiptSummary(receipts: TaskRunReceipt[]): string {
  const runIds = new Set<string>()
  const researchIds = new Set<string>()
  const materials = new Set<string>()
  const objects = new Set<string>()
  for (const receipt of receipts) {
    if (receipt.runId) runIds.add(receipt.runId)
    if (receipt.researchId) researchIds.add(receipt.researchId)
    for (const reference of receipt.references) {
      if (reference.kind === 'material') materials.add(reference.id)
      else objects.add(reference.id)
    }
  }
  const parts = [
    runIds.size > 0 ? `运行 ${[...runIds].slice(-3).join('、')}` : '',
    researchIds.size > 0 ? `研究 ${[...researchIds].slice(-3).join('、')}` : '',
    materials.size > 0 ? `材料 ${materials.size} 份` : '',
    objects.size > 0 ? `对象 ${[...objects].join('、')}` : '',
  ].filter(Boolean)
  return parts.join(' · ')
}
