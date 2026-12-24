import { afterEach, beforeEach, expect, test } from 'bun:test'

import { createDocsApi } from '../src/api/docs'
import { createDefaultProject, normalizeDesignProject } from '../src/components/workbench/design/canvasModel'
import {
  acceptCanvasProject,
  CANVAS_CACHE_SCHEMA_VERSION,
  deleteSessionCanvasCache,
  loadDesignProject,
  saveDesignProject,
  unwrapCanvasCacheRecord,
  wrapCanvasCacheRecord,
} from '../src/components/workbench/design/designCanvasStorage'
import { normalizeDeckDoc } from '../src/lib/deckLayouts'
import { DECK_CACHE_SCHEMA_VERSION, listDecks, loadDeck, normalizeCachedDeck, saveDeck } from '../src/lib/deckStorage'

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const cache = new Map<string, string>()
const deckKey = 'maxma.deck.fallback.migration-deck'
const canvasKey = 'maxmahere.design-canvas.v1:global'

beforeEach(() => {
  cache.clear()
  const storage: Storage = {
    get length() { return cache.size },
    clear: () => cache.clear(),
    getItem: (key) => cache.get(key) ?? null,
    key: (index) => [...cache.keys()][index] ?? null,
    setItem: (key, value) => { cache.set(key, value) },
    removeItem: (key) => { cache.delete(key) },
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
})

afterEach(() => {
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
  else delete (globalThis as { localStorage?: unknown }).localStorage
})

test('deck fallback reads legacy records and writes the current schema without changing revision', async () => {
  const deck = normalizeDeckDoc({ id: 'migration-deck', title: 'Legacy deck', revision: 7 })
  const current = { ...deck, schemaVersion: DECK_CACHE_SCHEMA_VERSION }
  cache.set(deckKey, JSON.stringify(deck))
  expect(await loadDeck(deck.id)).toEqual(current)
  expect(await listDecks()).toMatchObject([{ deckId: deck.id, schemaVersion: DECK_CACHE_SCHEMA_VERSION, revision: 7 }])

  const future = { ...deck, schemaVersion: DECK_CACHE_SCHEMA_VERSION + 1 }
  cache.set(deckKey, JSON.stringify(future))
  expect(await loadDeck(deck.id)).toEqual(future)
  expect(await saveDeck(future)).toBe(true)
  expect(JSON.parse(cache.get(deckKey)!)).toEqual(current)

  for (const schemaVersion of [null, '1', 0, -1, 1.5, Infinity]) {
    expect(normalizeCachedDeck({ ...deck, schemaVersion })).toEqual(current)
  }
  cache.set(deckKey, '{')
  expect(await loadDeck(deck.id)).toBeNull()
  expect(await listDecks()).toEqual([])
})

test('canvas cache metadata round-trips without entering the business project', () => {
  const project = createDefaultProject()
  const normalized = normalizeDesignProject(project)
  expect(unwrapCanvasCacheRecord(project)).toEqual({
    project: normalized, schemaVersion: CANVAS_CACHE_SCHEMA_VERSION, revision: null,
  })
  expect(unwrapCanvasCacheRecord({ ...project, schemaVersion: -1, revision: -1 })).toEqual({
    project: normalized, schemaVersion: CANVAS_CACHE_SCHEMA_VERSION, revision: null,
  })
  const record = wrapCanvasCacheRecord(project, CANVAS_CACHE_SCHEMA_VERSION + 1, 0)
  const decoded = unwrapCanvasCacheRecord(record)
  expect(decoded).toEqual({ project: normalized, schemaVersion: CANVAS_CACHE_SCHEMA_VERSION + 1, revision: 0 })
  expect(JSON.stringify(decoded.project)).toBe(JSON.stringify(normalized))
  expect(unwrapCanvasCacheRecord(null).project).toBeNull()
})

test('canvas fallback preserves the project shape for legacy and future records', async () => {
  const project = { ...createDefaultProject(), name: 'Legacy canvas' }
  const normalized = normalizeDesignProject(project)
  cache.set(canvasKey, JSON.stringify(project))
  expect(await loadDesignProject('global')).toEqual(normalized)
  cache.set(canvasKey, JSON.stringify(wrapCanvasCacheRecord(project, CANVAS_CACHE_SCHEMA_VERSION + 1, 8)))
  expect(await loadDesignProject('global')).toEqual(normalized)
  await saveDesignProject('global', project)
  expect(JSON.parse(cache.get(canvasKey)!)).toEqual({ ...project, schemaVersion: CANVAS_CACHE_SCHEMA_VERSION, revision: null })
  cache.set(canvasKey, '{')
  expect(await loadDesignProject('global')).toBeNull()
})

test('canvas fallback writes the known canonical revision at the record root', async () => {
  const key = 'cache-migration-canvas-revision'
  const project = createDefaultProject()
  try {
    acceptCanvasProject(key, project, 12)
    expect(JSON.parse(cache.get(`maxmahere.design-canvas.v1:${key}`)!)).toEqual({
      ...project, schemaVersion: CANVAS_CACHE_SCHEMA_VERSION, revision: 12,
    })
  } finally {
    await deleteSessionCanvasCache(key)
  }
})

test('document PUT includes runId only when supplied and exposes the receipt', async () => {
  const bodies: unknown[] = []
  const receipt = { status: 'committed' }
  const docs = createDocsApi(async <T>(_url: string, options?: RequestInit): Promise<T> => {
    bodies.push(JSON.parse(String(options?.body)))
    return { document: {}, receipt } as T
  })
  await docs.putDocument('canvas', 'migration-session', {}, null)
  const result = await docs.putDocument('deck', 'migration-session', {}, 0, 1, 'migration-run')
  expect(bodies).toEqual([
    { payload: {}, baseRevision: null },
    { payload: {}, baseRevision: 0, revision: 1, runId: 'migration-run' },
  ])
  expect(result.receipt).toEqual(receipt)
})
