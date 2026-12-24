import type { DeckDoc } from '@/types/deck'
import type { RunbookState } from '@/lib/runbook'

export function hasRunbookChange(current: RunbookState | undefined, next: RunbookState | undefined): boolean {
  return JSON.stringify(current ?? null) !== JSON.stringify(next ?? null)
}

export function contentBaseRevision(baseRevision: number | undefined, runbookProjected: boolean): number | undefined {
  return runbookProjected ? undefined : baseRevision
}

export function advanceDeckReplacement(current: DeckDoc | null, next: DeckDoc): DeckDoc {
  return {
    ...next,
    revision: current ? current.revision + 1 : next.revision,
    updatedAt: Date.now(),
  }
}
