import { expect, test } from 'bun:test'
import { createDocsApi } from '@/api/docs'
import { createDeckSync, notifyDeckSyncConflict, sessionDeckSync } from '@/components/workbench/deck/deckSync'
import { createDeckDoc } from '@/lib/deckLayouts'
import type { DeckDoc } from '@/types/deck'

function failure(status: number, code: string) {
  return Object.assign(new Error(code), { status, body: { error: { code } } })
}

function fixture(sessionKey: string, initial: DeckDoc | null, revision = 0) {
  let deck = initial
  let readError: Error | null = null
  let writeError: Error | null = null
  const puts: Array<{ deck: DeckDoc; base: number | null }> = []
  const cached = new Map<string, DeckDoc>()
  const response = (payload: DeckDoc) => ({
    document: { id: 'document', kind: 'deck' as const, sessionId: sessionKey, revision, updatedAt: payload.updatedAt, payload: { ...payload } },
  })
  const storage = {
    get: async () => {
      if (readError) throw readError
      if (!deck) throw failure(404, 'DOCUMENT_NOT_FOUND')
      return response(deck)
    },
    put: async (next: DeckDoc, base: number | null) => {
      puts.push({ deck: next, base })
      if (writeError) throw writeError
      if (base !== (deck ? revision : null)) throw failure(409, 'DOCUMENT_CONFLICT')
      revision = deck ? revision + 1 : 0
      deck = next
      return response(next)
    },
    save: async (next: DeckDoc) => { cached.set(next.id, next); return true },
  }
  return {
    storage, sync: createDeckSync(sessionKey, storage), puts, cached,
    setReadError: (error: Error | null) => { readError = error },
    setWriteError: (error: Error | null) => { writeError = error },
  }
}

const active = () => true
const edited = (deck: DeckDoc, title: string): DeckDoc => ({ ...deck, title, revision: deck.revision + 1, updatedAt: deck.updatedAt + 1 })

test('publishes confirmed layout only after canonical CAS and leaves the competing revision intact', async () => {
  const { storage, sync } = fixture('deck-sync-layout-cas', { ...createDeckDoc(), revision: 12 }, 12)
  const base = (await sync.load(null, active))!
  const confirmed = edited(base, 'Confirmed layout')
  const published: DeckDoc[] = []
  expect(await sync.commitCanonical(base, confirmed, active, (canonical) => published.push(canonical))).toBe(true)
  expect(published).toEqual([confirmed])

  const winner = edited(confirmed, 'Other window')
  await storage.put(winner, 13)
  const stale = edited(confirmed, 'Stale preview')
  await expect(sync.commitCanonical(published[0]!, stale, active, () => published.push(stale))).rejects.toThrow('DOCUMENT_CONFLICT')
  expect(published).toEqual([confirmed])
  expect((await storage.get()).document.payload).toEqual(winner)
})

test('applies the canonical timestamp and keeps the save broadcast from replacing the undoable edit', async () => {
  const { storage } = fixture('deck-sync-layout-broadcast', createDeckDoc(), 0)
  const key = 'deck-sync-layout-broadcast'
  const originalPut = storage.put
  let current = (await storage.get()).document.payload
  const baseUpdatedAt = current.updatedAt
  let following: Promise<unknown> | undefined
  const sync = createDeckSync(key, { ...storage, put: async (deck, base) => {
    const stamped = { ...deck, updatedAt: deck.updatedAt + 50 }
    const response = await originalPut(stamped, base)
    following = sync.follow(stamped, () => current.updatedAt === baseUpdatedAt, () => { throw Error('Own broadcast replaced confirmed commit') })
    return response
  } })
  const base = (await sync.load(null, active))!
  current = base
  const next = edited(base, 'Local confirmation')
  expect(await sync.commitCanonical(base, next, () => current === base, (confirmed) => { current = confirmed })).toBe(true)
  expect(current.updatedAt).toBe(next.updatedAt + 50)
  expect(await following).toBeNull()
})

test('uses the canonical payload, not local timestamps, and advances the envelope CAS revision', async () => {
  const canonical = createDeckDoc({ title: 'Canonical' })
  const { sync, puts } = fixture('deck-sync-cas', canonical, 23)
  const loaded = await sync.load(edited(canonical, 'Stale cache'), active)
  expect(loaded?.title).toBe('Canonical')
  await sync.save(loaded!)
  expect(puts).toHaveLength(0)
  const first = edited(loaded!, 'First edit')
  sync.edit(first)
  await sync.save(first)
  const second = edited(first, 'Second edit')
  sync.edit(second)
  await sync.save(second)
  expect(puts.map(({ base }) => base)).toEqual([23, 24])
})

test('keeps conflicting edits offline without adopting the winner or retrying against it', async () => {
  const canonical = createDeckDoc()
  const { sync, puts, cached, setWriteError } = fixture('deck-sync-conflict', canonical, 10)
  await sync.load(null, active)
  const local = edited(canonical, 'My edits')
  sync.edit(local)
  setWriteError(failure(409, 'DOCUMENT_CONFLICT'))
  await sync.save(local)
  expect(await sync.load(canonical, active)).toBe(local)
  expect(await sync.follow(edited(canonical, 'Other window'), active)).toBeNull()
  const next = edited(local, 'Further edits')
  sync.edit(next)
  await sync.save(next)
  expect(cached.get(local.id)).toBe(next)
  expect(puts.map(({ base }) => base)).toEqual([10])
})

test('recovers a persisted draft after reload without rebasing it onto the winner', async () => {
  const key = 'deck-sync-reload'
  const canonical = createDeckDoc()
  const { storage, puts, cached, setWriteError } = fixture(key, canonical, 38)
  const metadata = new Map<string, string>()
  const checkpoints = {
    getItem: (key: string) => metadata.get(key) ?? null,
    setItem: (key: string, value: string) => { metadata.set(key, value) },
  }
  const before = createDeckSync(key, storage, checkpoints)
  await before.load(null, active)
  const local = edited(canonical, 'Unsynced draft')
  before.edit(local)
  setWriteError(new Error('Offline'))
  await before.save(local)
  setWriteError(null)
  await storage.put(edited(canonical, 'Other window'), 38)

  const after = createDeckSync(key, storage, checkpoints)
  const reloaded = await after.load(cached.get(local.id) ?? null, active)
  expect(reloaded).toBe(local)
  await after.save(reloaded!)
  expect(puts.map(({ base }) => base)).toEqual([38, 38, 38])
  expect(after.isDirty()).toBe(true)
  expect((await storage.get()).document.payload.title).toBe('Other window')

  const restarted = createDeckSync(key, storage, checkpoints)
  expect(await restarted.load(cached.get(local.id) ?? null, active)).toBe(local)
  expect(restarted.getStatus()).toBe('conflict')
  await restarted.save(local)
  expect(puts).toHaveLength(3)
})

test('retries offline edits with an acknowledged CAS base', async () => {
  const canonical = createDeckDoc()
  const { sync, setWriteError, puts } = fixture('deck-sync-offline', canonical, 38)
  await sync.load(null, active)
  const next = edited(canonical, 'Offline edit')
  sync.edit(next)
  setWriteError(new Error('Offline'))
  await sync.save(next)
  setWriteError(null)
  await sync.save(next)
  expect(puts.map(({ base }) => base)).toEqual([38, 38])
  expect(sync.isDirty()).toBe(false)
})

test('creates only after an explicit missing document, not after a deleted session', async () => {
  const empty = fixture('deck-sync-empty', null)
  expect(await empty.sync.load(null, active)).toBeNull()
  const fresh = createDeckDoc()
  empty.sync.seed(fresh)
  await empty.sync.save(fresh)
  expect(empty.puts.map(({ base }) => base)).toEqual([null])
  const next = edited(fresh, 'Edit revision zero')
  empty.sync.edit(next)
  await empty.sync.save(next)
  expect(empty.puts.map(({ base }) => base)).toEqual([null, 0])

  const deleted = fixture('deck-sync-deleted', null)
  deleted.setReadError(failure(404, 'SESSION_NOT_FOUND'))
  const local = createDeckDoc()
  expect(await deleted.sync.load(local, active)).toBe(local)
  deleted.sync.edit(local)
  await deleted.sync.save(local)
  expect(deleted.cached.get(local.id)).toBe(local)
  expect(deleted.puts).toHaveLength(0)
})

test('does not overwrite a revision-zero document created by another window', async () => {
  const { sync, storage, puts, cached } = fixture('deck-sync-concurrent-create', null)
  await sync.load(null, active)
  const winner = createDeckDoc({ title: 'First window' })
  await storage.put(winner, null)
  const draft = createDeckDoc({ title: 'Local draft' })
  sync.seed(draft)
  await sync.save(draft)
  expect(puts.map(({ base }) => base)).toEqual([null, null])
  expect((await storage.get()).document.payload.title).toBe(winner.title)
  expect(cached.get(draft.id)).toBe(draft)
  expect(sync.isDirty()).toBe(true)
})

test('preserves null and zero on the wire, and omits an unspecified base', async () => {
  const bodies: unknown[] = []
  const api = createDocsApi(async <T>(_url: string, options?: RequestInit) => {
    bodies.push(JSON.parse(String(options?.body)))
    return {} as T
  })
  await api.putDocument('deck', 's', {}, null)
  await api.putDocument('deck', 's', {}, 0)
  await api.putDocument('canvas', 's', {})
  expect(bodies).toEqual([{ payload: {}, baseRevision: null }, { payload: {}, baseRevision: 0 }, { payload: {} }])
})

test('putDocument 显式传入演示 revision 时同步到统一文档行 revision', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const api = createDocsApi(async <T>(_url: string, options?: RequestInit) => {
    bodies.push(JSON.parse(String(options?.body)) as Record<string, unknown>)
    return { document: { revision: 6 } } as T
  })
  await api.putDocument('deck', 's', { revision: 6 }, 4, 6)
  expect(bodies).toEqual([{ payload: { revision: 6 }, baseRevision: 4, revision: 6 }])
})

test('a WebSocket conflict checkpoints only the draft for the event session', async () => {
  const initial = createDeckDoc()
  const conflicted = fixture('deck-sync-ws-conflict', initial, 2)
  const other = fixture('deck-sync-ws-other', initial, 2)
  const sync = sessionDeckSync('deck-sync-ws-conflict', conflicted.storage)
  const otherSync = sessionDeckSync('deck-sync-ws-other', other.storage)
  await sync.load(null, active)
  await otherSync.load(null, active)
  await notifyDeckSyncConflict('deck-sync-ws-other')
  expect(otherSync.isDirty()).toBe(false)
  const draft = edited(initial, 'Keep my draft')
  const otherDraft = edited(initial, 'Unrelated edit')
  sync.edit(draft)
  otherSync.edit(otherDraft)
  await notifyDeckSyncConflict('deck-sync-ws-conflict')
  expect(conflicted.cached.get(draft.id)).toBe(draft)
  await sync.save(draft)
  await otherSync.save(otherDraft)
  expect(conflicted.puts).toHaveLength(0)
  expect(sync.isDirty()).toBe(true)
  expect(other.puts).toEqual([{ deck: otherDraft, base: 2 }])
})

test('does not send a queued draft when a WebSocket conflict arrives during the base lookup', async () => {
  const key = 'deck-sync-conflict-during-lookup'
  const { storage, puts } = fixture(key, null)
  let started!: () => void
  let resume!: () => void
  const lookupStarted = new Promise<void>((resolve) => { started = resolve })
  const lookupPending = new Promise<void>((resolve) => { resume = resolve })
  const sync = sessionDeckSync(key, {
    ...storage,
    get: async () => {
      started()
      await lookupPending
      return storage.get()
    },
  })
  const draft = createDeckDoc()
  sync.edit(draft)
  const save = sync.save(draft)
  await lookupStarted
  await notifyDeckSyncConflict(key)
  resume()
  await save
  expect(puts).toHaveLength(0)
  expect(sync.isDirty()).toBe(true)
})

test('loads read-only legacy data without using its revision as a CAS base', async () => {
  const key = 'deck-sync-legacy-read-only'
  const legacy = createDeckDoc({ title: 'Legacy snapshot' })
  const { storage, puts, cached } = fixture(key, legacy, 9)
  const sync = createDeckSync(key, { ...storage, get: async () => ({ ...await storage.get(), readOnly: true }) })
  const loaded = await sync.load(null, active)
  expect(loaded?.title).toBe('Legacy snapshot')
  const draft = edited(loaded!, 'Keep offline')
  sync.edit(draft)
  await sync.save(draft)
  expect(cached.get(draft.id)).toBe(draft)
  expect(puts).toHaveLength(0)
})

test('an offline cache without a base cannot overwrite an existing canonical deck', async () => {
  const canonical = createDeckDoc()
  const { sync, setReadError, puts } = fixture('deck-sync-unknown', canonical, 46)
  const local = edited(canonical, 'Offline cache')
  setReadError(new Error('Offline'))
  expect(await sync.load(local, active)).toBe(local)
  const next = edited(local, 'Local edits')
  sync.edit(next)
  setReadError(null)
  await sync.save(next)
  expect(puts).toHaveLength(0)
})

test('discard cancels a queued write before replacing the active deck', async () => {
  const canonical = createDeckDoc()
  const { sync, cached, puts } = fixture('deck-sync-discard', canonical, 6)
  await sync.load(null, active)
  const local = edited(canonical, 'Queued edit')
  sync.edit(local)
  const queued = sync.save(local)
  await sync.discard(local)
  cached.delete(local.id)
  const next = createDeckDoc()
  sync.edit(next)
  await sync.save(next)
  await queued
  expect(cached.has(local.id)).toBe(false)
  expect(puts).toEqual([{ deck: next, base: 6 }])
})

test('ignores foreign and cancelled canonical reads', async () => {
  const canonical = createDeckDoc()
  const { storage } = fixture('other-session', canonical, 6)
  const local = createDeckDoc()
  expect(await createDeckSync('my-session', storage).load(local, active)).toBe(local)
  expect(await createDeckSync('other-session', storage).load(local, () => false)).toBeNull()
})

test('reports pending and conflict, then accepts the server version without a PUT and resumes CAS', async () => {
  const canonical = createDeckDoc()
  const { sync, storage, puts } = fixture('deck-sync-recovery', canonical, 5)
  const current = (await sync.load(null, active))!
  const states: string[] = []
  const unsubscribe = sync.subscribe(() => states.push(sync.getStatus()))
  const draft = edited(current, 'Local draft')
  sync.edit(draft)
  await storage.put(edited(current, 'Server version'), 5)
  await sync.save(draft)
  expect(states).toEqual(['pending', 'conflict'])

  let recovered = current
  expect(await sync.acceptRemote(draft, active, (deck) => { recovered = deck })).toBe(true)
  expect(puts.map(({ base }) => base)).toEqual([5, 5])
  expect(recovered.title).toBe('Server version')
  expect(states).toEqual(['pending', 'conflict', 'idle'])

  const next = edited(recovered, 'New edit after recovery')
  sync.edit(next)
  await sync.save(next)
  expect(puts.map(({ base }) => base)).toEqual([5, 5, 6])
  expect(states).toEqual(['pending', 'conflict', 'idle', 'pending', 'idle'])
  unsubscribe()
})

test('recovery preserves the draft if offline, legacy-only, or edited during the remote read', async () => {
  const key = 'deck-sync-recovery-race'
  const canonical = createDeckDoc()
  const { storage, puts, cached, setReadError } = fixture(key, canonical, 7)
  let readOnly = false
  let onRead = () => {}
  const sync = createDeckSync(key, { ...storage, get: async () => {
    onRead()
    return { ...await storage.get(), readOnly }
  } })
  await sync.load(null, active)
  const draft = edited(canonical, 'Draft')
  sync.edit(draft)
  await sync.markConflict()
  const failIfApplied = () => { throw new Error('Should not apply remote') }
  setReadError(new Error('Offline'))
  expect(await sync.acceptRemote(draft, active, failIfApplied)).toBe(false)
  expect(cached.get(draft.id)).toBe(draft)
  setReadError(null)
  readOnly = true
  expect(await sync.acceptRemote(draft, active, failIfApplied)).toBe(false)
  readOnly = false
  let current = true
  onRead = () => { current = false }
  expect(await sync.acceptRemote(draft, () => current, failIfApplied)).toBe(false)
  expect(await sync.load(null, active)).toBe(draft)
  const newer = edited(draft, 'Further edits')
  onRead = () => { sync.edit(newer) }
  expect(await sync.acceptRemote(draft, active, failIfApplied)).toBe(false)
  expect(await sync.load(null, active)).toBe(newer)
  expect(sync.getStatus()).toBe('conflict')
  expect(puts).toHaveLength(0)
})
