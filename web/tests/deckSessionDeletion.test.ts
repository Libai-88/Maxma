import { expect, test } from 'bun:test'
import { createSessionsApi } from '@/api/sessions'
import { createDeckDoc } from '@/lib/deckLayouts'
import {
  deckSyncCheckpointKey,
  loadActiveDeckId,
  loadDeck,
  onDeckSessionDeleted,
  saveActiveDeckId,
  saveDeck,
} from '@/lib/deckStorage'

test('session deletion purges owned decks and checkpoints without deleting shared decks', async () => {
  const data = new Map<string, string>()
  const storage = {
    get length() { return data.size },
    key: (n: number) => [...data.keys()][n] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
  const browser = new EventTarget()
  const originals = new Map<string, PropertyDescriptor | undefined>()
  for (const [key, value] of Object.entries({ localStorage: storage, window: browser })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  const notifications: string[] = []
  const unsubscribe = onDeckSessionDeleted((key) => notifications.push(key))
  try {
    const key = 'deck-cache-session-delete'
    const other = 'deck-cache-session-other'
    const deck = createDeckDoc()
    const legacy = createDeckDoc()
    const shared = createDeckDoc()
    await saveDeck(legacy)
    data.delete(`maxma.deck.owner.global:${legacy.id}`)
    storage.setItem(deckSyncCheckpointKey(key), JSON.stringify({ id: legacy.id, dirty: true }))
    await saveDeck(deck, key)
    await saveDeck(shared, key)
    saveActiveDeckId(key, deck.id)
    saveActiveDeckId(other, shared.id)
    storage.setItem(deckSyncCheckpointKey(other), JSON.stringify({ id: shared.id }))

    const api = createSessionsApi(async <T>() => ({ status: 'deleted' }) as T)
    const failingApi = createSessionsApi(async () => { throw new Error('Delete failed') })
    await expect(failingApi.deleteSession(key)).rejects.toThrow('Delete failed')
    expect(await loadDeck(deck.id)).not.toBeNull()
    expect(notifications).toEqual([])
    await api.deleteSession(key)

    expect(await loadDeck(deck.id)).toBeNull()
    expect(await loadDeck(legacy.id)).toBeNull()
    expect(await loadDeck(shared.id)).not.toBeNull()
    expect(loadActiveDeckId(key)).toBeNull()
    expect(loadActiveDeckId(other)).toBe(shared.id)
    expect(storage.getItem(deckSyncCheckpointKey(key))).toBeNull()
    expect(storage.getItem(deckSyncCheckpointKey(other))).not.toBeNull()
    expect(await saveDeck(deck, key)).toBe(false)
    saveActiveDeckId(key, deck.id)
    expect(loadActiveDeckId(key)).toBeNull()
    expect(notifications).toEqual([key])

    const deletedKey = [...data.keys()].find((item) => item.endsWith(key))!
    browser.dispatchEvent(Object.assign(new Event('storage'), { storageArea: storage, key: deletedKey, newValue: '1' }))
    expect(notifications).toEqual([key, key])
  } finally {
    unsubscribe()
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
