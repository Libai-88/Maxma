import { expect, test } from 'bun:test'
import { createDeckDoc } from '@/lib/deckLayouts'
import { createRunbookState } from '@/lib/runbook'
import { advanceDeckReplacement, contentBaseRevision, hasRunbookChange } from '@/components/workbench/deck/deckRevision'

function runbook() {
  return createRunbookState('guided')
}

test('runbook revision changes only when the runbook body changes', () => {
  const deck = createDeckDoc({ title: 'Deck' })
  expect(hasRunbookChange(deck.runbook, deck.runbook)).toBe(false)
  expect(hasRunbookChange(deck.runbook, runbook())).toBe(true)
})

test('mixed runbook and content apply validates the request base once, then uses the projected revision', () => {
  expect(contentBaseRevision(7, false)).toBe(7)
  expect(contentBaseRevision(7, true)).toBeUndefined()
})

test('replacement advances the session revision even when the imported Deck revision is lower', () => {
  const current = { ...createDeckDoc({ title: 'Current' }), revision: 9 }
  const imported = { ...createDeckDoc({ title: 'Imported' }), revision: 1, updatedAt: 1 }
  const next = advanceDeckReplacement(current, imported)
  expect(next.id).toBe(imported.id)
  expect(next.revision).toBe(10)
  expect(next.updatedAt).toBeGreaterThan(1)
})

test('first Deck keeps its source revision when there is no current session Deck', () => {
  const imported = { ...createDeckDoc(), revision: 4 }
  expect(advanceDeckReplacement(null, imported).revision).toBe(4)
})
