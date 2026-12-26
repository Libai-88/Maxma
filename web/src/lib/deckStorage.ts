/**
 * 演示文稿本地持久化：IndexedDB 为主，localStorage 兜底（隐私模式/测试环境）。
 * 每份 DeckDoc 以 id 为主键；会话只记住“最后打开的 deckId”。
 */
import type { DeckDoc, DeckSummary } from '@/types/deck'
import { normalizeDeckDoc, slideTitle } from './deckLayouts'

const DB_NAME = 'maxma-decks'
const DB_VERSION = 2
export const DECK_CACHE_SCHEMA_VERSION = 1
const STORE = 'decks'
export const deckBackupStore = { name: STORE, open: openDb }
const FALLBACK_PREFIX = 'maxma.deck.fallback.'
const ACTIVE_PREFIX = 'maxma.deck.active.'
const OWNER_PREFIX = 'maxma.deck.owner.'
const CHECKPOINT_PREFIX = 'maxma.deck.sync.'
const DELETED_PREFIX = 'maxma.deck.deleted.'
const DELETE_EVENT = 'maxma:deck-session-deleted'
const deletedSessions = new Set<string>()

export const deckSyncCheckpointKey = (sessionKey: string) => CHECKPOINT_PREFIX + sessionKey
const deckOwnerPrefix = (sessionKey: string) => `${OWNER_PREFIX}${encodeURIComponent(sessionKey)}:`

export function isDeckSessionDeleted(sessionKey: string): boolean {
  if (deletedSessions.has(sessionKey)) return true
  try { return localStorage.getItem(DELETED_PREFIX + sessionKey) === '1' } catch { return false }
}

export function onDeckSessionDeleted(listener: (sessionKey: string) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const local = (event: Event) => listener((event as CustomEvent<string>).detail)
  const crossWindow = (event: StorageEvent) => {
    if (event.newValue === '1' && event.key?.startsWith(DELETED_PREFIX)) {
      const sessionKey = event.key.slice(DELETED_PREFIX.length)
      deletedSessions.add(sessionKey)
      listener(sessionKey)
    }
  }
  window.addEventListener(DELETE_EVENT, local)
  window.addEventListener('storage', crossWindow)
  return () => {
    window.removeEventListener(DELETE_EVENT, local)
    window.removeEventListener('storage', crossWindow)
  }
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined'
}

/**
 * 连接复用。
 *
 * 此前每次 load/save 都 `open + 用完 close`：演示每 420ms 防抖写一次、切会话要读一次，
 * 等于每几百毫秒重建一次连接。连接常驻一个即可，被浏览器回收（版本升级、隐私清理）
 * 时清掉缓存、下次自动重开。
 */
let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' })
    }
    request.onsuccess = () => {
      const db = request.result
      db.onclose = () => { dbPromise = null }
      db.onversionchange = () => {
        db.close()
        dbPromise = null
      }
      resolve(db)
    }
    request.onerror = () => {
      dbPromise = null
      reject(request.error ?? new Error('无法打开演示数据库'))
    }
  })
  return dbPromise
}

/** 测试用：丢掉缓存的连接，下一次操作重新打开。 */
export function resetDeckDbConnection(): void {
  const pending = dbPromise
  dbPromise = null
  void pending?.then((db) => {
    try { db.close() } catch { /* 已关闭 */ }
  }).catch(() => {})
}

export function normalizeCachedDeck(raw: unknown): DeckDoc {
  const version = (raw as { schemaVersion?: unknown } | null)?.schemaVersion
  return {
    ...normalizeDeckDoc(raw),
    schemaVersion: typeof version === 'number' && Number.isSafeInteger(version) && version > 0
      ? version : DECK_CACHE_SCHEMA_VERSION,
  }
}

function fallbackRead(id: string): DeckDoc | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(FALLBACK_PREFIX + id)
    if (!raw) return null
    return normalizeCachedDeck(JSON.parse(raw))
  } catch {
    return null
  }
}

function fallbackWrite(deck: DeckDoc): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    localStorage.setItem(FALLBACK_PREFIX + deck.id, JSON.stringify(deck))
    return true
  } catch {
    return false
  }
}

function fallbackList(): DeckDoc[] {
  if (typeof localStorage === 'undefined') return []
  const out: DeckDoc[] = []
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index) ?? ''
      if (!key.startsWith(FALLBACK_PREFIX)) continue
      const raw = localStorage.getItem(key)
      if (!raw) continue
      try { out.push(normalizeCachedDeck(JSON.parse(raw))) } catch { /* skip corrupt */ }
    }
  } catch { /* storage blocked */ }
  return out
}

export async function loadDeck(id: string): Promise<DeckDoc | null> {
  if (!id) return null
  if (!hasIndexedDb()) return fallbackRead(id)
  try {
    const db = await openDb()
    const value = await new Promise<unknown>((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    return value ? normalizeCachedDeck(value) : fallbackRead(id)
  } catch {
    return fallbackRead(id)
  }
}

export async function saveDeck(deck: DeckDoc, sessionKey = 'global'): Promise<boolean> {
  if (isDeckSessionDeleted(sessionKey)) return false
  const normalized = { ...normalizeDeckDoc(deck), schemaVersion: DECK_CACHE_SCHEMA_VERSION }
  try { localStorage.setItem(deckOwnerPrefix(sessionKey) + normalized.id, '1') } catch { /* storage blocked */ }
  const saveFallback = () => !isDeckSessionDeleted(sessionKey) && fallbackWrite(normalized)
  if (!hasIndexedDb()) return saveFallback()
  try {
    const db = await openDb()
    if (isDeckSessionDeleted(sessionKey)) return false
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put(normalized)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('演示保存被中止'))
    })
    return true
  } catch {
    return saveFallback()
  }
}

export async function deleteDeck(id: string): Promise<void> {
  if (!id) return
  if (hasIndexedDb()) {
    try {
      const db = await openDb()
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE, 'readwrite')
        tx.objectStore(STORE).delete(id)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      })
    } catch { /* fall through to fallback cleanup */ }
  }
  if (typeof localStorage !== 'undefined') {
    try { localStorage.removeItem(FALLBACK_PREFIX + id) } catch { /* ignore */ }
  }
}

export function summarizeDeckList(decks: DeckDoc[]): DeckSummary[] {
  return decks
    .map((deck) => ({
      deckId: deck.id,
      ...(deck.schemaVersion === undefined ? {} : { schemaVersion: deck.schemaVersion }),
      title: deck.title,
      aspect: deck.aspect,
      themeId: deck.themeId,
      revision: deck.revision,
      updatedAt: deck.updatedAt,
      slideCount: deck.slides.length,
      slides: [],
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function listDecks(): Promise<DeckSummary[]> {
  if (!hasIndexedDb()) return summarizeDeckList(fallbackList())
  try {
    const db = await openDb()
    const values = await new Promise<unknown[]>((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll()
      request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : [])
      request.onerror = () => reject(request.error)
    })
    const decks = values.map(normalizeCachedDeck)
    return summarizeDeckList(decks)
  } catch {
    return summarizeDeckList(fallbackList())
  }
}

export function loadActiveDeckId(sessionKey: string): string | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const value = localStorage.getItem(ACTIVE_PREFIX + sessionKey)
    return value && /^[A-Za-z0-9_-]{3,80}$/.test(value) ? value : null
  } catch {
    return null
  }
}

export function saveActiveDeckId(sessionKey: string, deckId: string): void {
  if (typeof localStorage === 'undefined' || isDeckSessionDeleted(sessionKey)) return
  try {
    if (deckId) {
      localStorage.setItem(deckOwnerPrefix(sessionKey) + deckId, '1')
      localStorage.setItem(ACTIVE_PREFIX + sessionKey, deckId)
    } else localStorage.removeItem(ACTIVE_PREFIX + sessionKey)
  } catch { /* storage blocked */ }
}

export async function deleteSessionDeckCache(sessionKey: string): Promise<void> {
  if (!sessionKey || sessionKey === 'global') return
  deletedSessions.add(sessionKey)
  const owned = new Set<string>()
  const shared = new Set<string>()
  let scanned = false
  try {
    localStorage.setItem(DELETED_PREFIX + sessionKey, '1')
    const ownedPrefix = deckOwnerPrefix(sessionKey)
    const activeKey = ACTIVE_PREFIX + sessionKey
    const checkpointKey = deckSyncCheckpointKey(sessionKey)
    const remove = [activeKey, checkpointKey]
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i) ?? ''
      if (key.startsWith(OWNER_PREFIX)) {
        const id = key.slice(key.lastIndexOf(':') + 1)
        if (key.startsWith(ownedPrefix)) {
          owned.add(id)
          remove.push(key)
        } else shared.add(id)
      } else if (key.startsWith(ACTIVE_PREFIX) || key.startsWith(CHECKPOINT_PREFIX)) {
        const raw = localStorage.getItem(key)
        let id: unknown = raw
        if (raw && key.startsWith(CHECKPOINT_PREFIX)) {
          try { id = (JSON.parse(raw) as { id?: unknown } | null)?.id } catch { id = null }
        }
        if (typeof id === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(id)) {
          (key === activeKey || key === checkpointKey ? owned : shared).add(id)
        }
      }
    }
    scanned = true
    for (const key of remove) localStorage.removeItem(key)
  } catch { /* Without ownership metadata it is unsafe to delete shared Deck rows. */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DELETE_EVENT, { detail: sessionKey }))
  if (scanned) await Promise.all([...owned].filter((id) => !shared.has(id)).map(deleteDeck))
}

export function deckExportName(deck: DeckDoc): string {
  const base = deck.title.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  return base || '演示文稿'
}

export function deckSlideLabel(deck: DeckDoc, index: number): string {
  const slide = deck.slides[index]
  return slide ? slideTitle(slide) : '空白幻灯片'
}
