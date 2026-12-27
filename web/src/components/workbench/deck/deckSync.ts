import type { StoredCanvasDocument } from '@/api/docs'
import type { DeckDoc } from '@/types/deck'
import { normalizeDeckDoc } from '@/lib/deckLayouts'
import { deckSyncCheckpointKey, isDeckSessionDeleted, onDeckSessionDeleted } from '@/lib/deckStorage'

interface DeckSyncStorage {
  get(): Promise<{ document: StoredCanvasDocument; readOnly?: boolean }>
  put(deck: DeckDoc, baseRevision: number | null): Promise<{ document: StoredCanvasDocument }>
  save(deck: DeckDoc): Promise<boolean>
}

const sessionSyncs = new Map<string, ReturnType<typeof createDeckSync>>()
onDeckSessionDeleted((sessionKey) => { sessionSyncs.delete(sessionKey) })

export function sessionDeckSync(sessionKey: string, storage: DeckSyncStorage) {
  const cached = sessionSyncs.get(sessionKey)
  if (cached) return cached
  const sync = createDeckSync(sessionKey, storage)
  sessionSyncs.set(sessionKey, sync)
  return sync
}

export function notifyDeckSyncConflict(sessionKey: string) {
  return sessionSyncs.get(sessionKey)?.markConflict()
}

function errorCode(error: unknown): string | undefined {
  return (error as { body?: { error?: { code?: string } } } | null)?.body?.error?.code
}

function validRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export type DeckSyncStatus = 'idle' | 'pending' | 'conflict'

interface Checkpoint {
  id: string
  updatedAt: number
  revision: number
  baseRevision?: number | null
  dirty: boolean
  blocked?: boolean
}

export function createDeckSync(sessionKey: string, storage: DeckSyncStorage, checkpoints?: Pick<Storage, 'getItem' | 'setItem'>) {
  const remote = sessionKey !== 'global'
  const checkpointKey = deckSyncCheckpointKey(sessionKey)
  const deleted = () => remote && isDeckSessionDeleted(sessionKey)
  let baseRevision: number | null | undefined
  let readOnly = false
  const canonicalDecks = new WeakSet<DeckDoc>()
  let pending: DeckDoc | null = null
  let blocked = false
  let canSeed = false
  let remoteWork = Promise.resolve()
  let localWork = Promise.resolve()
  const localWrites = new Map<string, DeckDoc>()
  const locallySaved = new WeakSet<DeckDoc>()
  const listeners = new Set<() => void>()
  let status: DeckSyncStatus = 'idle'

  function updateStatus() {
    const next = !remote || !pending || deleted() ? 'idle' : blocked ? 'conflict' : 'pending'
    if (status === next) return
    status = next
    for (const listener of listeners) listener()
  }

  function checkpoint(deck: DeckDoc, dirty: boolean) {
    if (!remote || deleted()) return
    try {
      const { id, revision, updatedAt } = deck
      const store = checkpoints ?? localStorage
      store.setItem(checkpointKey, JSON.stringify({ id, revision, updatedAt, baseRevision, dirty, blocked: dirty && blocked }))
    } catch { /* IndexedDB still holds the deck */ }
  }

  function persist(deck: DeckDoc) {
    if (locallySaved.has(deck) || localWrites.get(deck.id) === deck) return
    localWrites.set(deck.id, deck)
    localWork = localWork.then(async () => {
      if (localWrites.get(deck.id) !== deck) return
      const saved = !deleted() && await storage.save(deck).catch(() => false)
      if (localWrites.get(deck.id) !== deck) return
      localWrites.delete(deck.id)
      if (saved) locallySaved.add(deck)
    })
  }

  async function readRemote(): Promise<{ deck: DeckDoc; revision: number | undefined } | { deck: null; revision: null } | null> {
    if (deleted()) return null
    try {
      const response = await storage.get()
      const document = response.document
      if (deleted() || document.sessionId !== sessionKey || document.kind !== 'deck' || !validRevision(document.revision)) return null
      return { deck: normalizeDeckDoc(document.payload), revision: response.readOnly ? undefined : document.revision }
    } catch (error) {
      // A missing document permits creation; a missing session or transport failure does not.
      if (errorCode(error) === 'DOCUMENT_NOT_FOUND') return { deck: null, revision: null }
      return null
    }
  }

  function accept(deck: DeckDoc, revision: number | undefined) {
    baseRevision = revision
    readOnly = revision === undefined
    if (!readOnly) canonicalDecks.add(deck)
    checkpoint(deck, false)
    persist(deck)
  }

  function markConflict() {
    if (!remote || !pending) return
    blocked = true
    persist(pending)
    checkpoint(pending, true)
    updateStatus()
    return localWork
  }

  type FlushStatus = 'synced' | 'disabled' | 'deleted' | 'conflict' | 'read_only' | 'offline' | 'superseded'

  function writeCanonical(deck: DeckDoc): Promise<FlushStatus> {
    if (pending === deck) checkpoint(deck, true)
    const write = remoteWork.then(async (): Promise<FlushStatus> => {
      if (deleted()) return 'deleted'
      if (blocked) return 'conflict'
      if (pending !== deck) {
        if (canonicalDecks.has(deck)) return 'synced'
        if (pending) return 'superseded'
        return readOnly ? 'read_only' : 'offline'
      }
      let revision = baseRevision
      if (revision === undefined || readOnly) {
        const result = await readRemote()
        if (deleted()) return 'deleted'
        if (blocked) return 'conflict'
        if (pending !== deck) return 'superseded'
        if (!result) return 'offline'
        if (result.deck) {
          if (result.revision === undefined) return 'read_only'
          // A draft made without a known writable base cannot replace an existing document.
          void markConflict()
          return 'conflict'
        }
        if (readOnly) return 'read_only'
        revision = baseRevision = result.revision
      }
      try {
        const { document } = await storage.put(deck, revision)
        if (deleted()) return 'deleted'
        if (blocked) return 'conflict'
        if (document.sessionId !== sessionKey || document.kind !== 'deck' || !validRevision(document.revision)) return 'offline'
        baseRevision = document.revision
        canonicalDecks.add(deck)
        if (pending === deck) {
          pending = null
          checkpoint(deck, false)
          updateStatus()
        } else if (pending && (locallySaved.has(pending) || localWrites.get(pending.id) === pending)) {
          checkpoint(pending, true)
        }
        return 'synced'
      } catch (error) {
        if (deleted()) return 'deleted'
        if ((error as { status?: number } | null)?.status === 409 || errorCode(error) === 'SESSION_NOT_FOUND') void markConflict()
        return blocked ? 'conflict' : 'offline'
      }
    })
    remoteWork = write.then(() => undefined)
    return write
  }

  return {
    markConflict,
    getStatus: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    async acceptRemote(draft: DeckDoc, isCurrent: () => boolean, apply: (deck: DeckDoc) => void) {
      const canResolve = () => !deleted() && blocked && pending === draft && isCurrent()
      if (!canResolve()) return false
      await remoteWork
      if (!canResolve()) return false
      const result = await readRemote()
      if (!canResolve() || !result?.deck || result.revision === undefined) return false
      if (typeof baseRevision === 'number' && result.revision < baseRevision) return false
      pending = null
      blocked = false
      accept(result.deck, result.revision)
      apply(result.deck)
      updateStatus()
      return true
    },

    async load(local: DeckDoc | null, isCurrent: () => boolean, apply?: (deck: DeckDoc) => void) {
      if (!remote) return local
      if (deleted()) return null
      if (pending) return pending
      try {
        const raw = (checkpoints ?? localStorage).getItem(checkpointKey)
        const stored = raw ? JSON.parse(raw) as Checkpoint : null
        if (local && stored && stored.id === local.id && stored.revision === local.revision && stored.updatedAt === local.updatedAt) {
          baseRevision = stored.baseRevision === null || validRevision(stored.baseRevision) ? stored.baseRevision : undefined
          if (stored.dirty) {
            blocked = stored.blocked === true
            pending = local
            updateStatus()
            return local
          }
        }
      } catch { /* Fall back to the session's local deck if offline. */ }
      const result = await readRemote()
      if (!isCurrent()) return null
      if (pending) return pending
      canSeed = Boolean(result && !result.deck && baseRevision === undefined)
      if (result?.deck) {
        blocked = false
        accept(result.deck, result.revision)
        apply?.(result.deck)
      } else if (result && baseRevision === undefined) {
        baseRevision = result.revision
        if (local) pending = local
      }
      updateStatus()
      return result?.deck ?? local
    },

    seed(deck: DeckDoc) {
      if (canSeed) pending = deck
      canSeed = false
      updateStatus()
    },

    edit(deck: DeckDoc) {
      pending = deck
      updateStatus()
    },

    isDirty() {
      return pending !== null
    },

    save(deck: DeckDoc) {
      persist(deck)
      if (pending !== deck || deleted()) return
      if (!remote) {
        pending = null
        return
      }
      return writeCanonical(deck)
    },

    async flushCanonical(deck: DeckDoc): Promise<FlushStatus> {
      if (deleted()) return 'deleted'
      persist(deck)
      if (!remote) return 'disabled'
      const status = await writeCanonical(deck)
      if (status !== 'synced') await localWork
      return status
    },

    commitCanonical(base: DeckDoc, next: DeckDoc, isCurrent: () => boolean, publish: (deck: DeckDoc) => void) {
      const write = remoteWork.then(async () => {
        if (!isCurrent() || deleted() || pending || blocked || !canonicalDecks.has(base) || baseRevision !== base.revision) return false
        const { document } = await storage.put(next, baseRevision)
        if (deleted() || document.kind !== 'deck' || document.sessionId !== sessionKey || document.revision !== next.revision) return false
        const canonical = { ...next, updatedAt: document.updatedAt }
        accept(canonical, document.revision)
        if (isCurrent()) publish(canonical)
        return true
      })
      remoteWork = write.then(() => undefined, () => undefined)
      return write
    },

    discard(deck: DeckDoc) {
      if (pending === deck) pending = null
      localWrites.delete(deck.id)
      updateStatus()
      return localWork
    },

    async follow(candidate: DeckDoc, isCurrent: () => boolean, apply?: (deck: DeckDoc) => void) {
      if (!remote) return null
      await remoteWork
      if (!isCurrent() || pending) return null
      const result = await readRemote()
      if (!isCurrent() || pending || !result?.deck) return null
      if (result.deck.updatedAt < candidate.updatedAt) return null
      if (typeof baseRevision === 'number' && (result.revision === undefined || result.revision < baseRevision)) return null
      accept(result.deck, result.revision)
      apply?.(result.deck)
      return result.deck
    },
  }
}
