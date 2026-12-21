/**
 * 演示文稿本地持久化：IndexedDB 为主，localStorage 兜底（隐私模式/测试环境）。
 * 每份 DeckDoc 以 id 为主键；会话只记住“最后打开的 deckId”。
 */
import type { DeckDoc, DeckSummary } from '@/types/deck'
import { normalizeDeckDoc, slideTitle } from './deckLayouts'

const DB_NAME = 'maxma-decks'
const DB_VERSION = 1
const STORE = 'decks'
const FALLBACK_PREFIX = 'maxma.deck.fallback.'
const ACTIVE_PREFIX = 'maxma.deck.active.'

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined'
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('无法打开演示数据库'))
  })
}

function fallbackRead(id: string): DeckDoc | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(FALLBACK_PREFIX + id)
    if (!raw) return null
    return normalizeDeckDoc(JSON.parse(raw) as unknown)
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
      try { out.push(normalizeDeckDoc(JSON.parse(raw) as unknown)) } catch { /* skip corrupt */ }
    }
  } catch { /* storage blocked */ }
  return out
}

export async function loadDeck(id: string): Promise<DeckDoc | null> {
  if (!id) return null
  if (!hasIndexedDb()) return fallbackRead(id)
  try {
    const db = await openDb()
    try {
      const value = await new Promise<unknown>((resolve, reject) => {
        const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      return value ? normalizeDeckDoc(value) : fallbackRead(id)
    } finally {
      db.close()
    }
  } catch {
    return fallbackRead(id)
  }
}

export async function saveDeck(deck: DeckDoc): Promise<boolean> {
  const normalized = normalizeDeckDoc(deck)
  if (!hasIndexedDb()) return fallbackWrite(normalized)
  try {
    const db = await openDb()
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite')
        tx.objectStore(STORE).put(normalized)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error ?? new Error('演示保存被中止'))
      })
      return true
    } finally {
      db.close()
    }
  } catch {
    return fallbackWrite(normalized)
  }
}

export async function deleteDeck(id: string): Promise<void> {
  if (!id) return
  if (hasIndexedDb()) {
    try {
      const db = await openDb()
      try {
        await new Promise<void>((resolve) => {
          const tx = db.transaction(STORE, 'readwrite')
          tx.objectStore(STORE).delete(id)
          tx.oncomplete = () => resolve()
          tx.onerror = () => resolve()
        })
      } finally {
        db.close()
      }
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
    try {
      const values = await new Promise<unknown[]>((resolve, reject) => {
        const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll()
        request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : [])
        request.onerror = () => reject(request.error)
      })
      const decks = values.map((value) => normalizeDeckDoc(value))
      return summarizeDeckList(decks)
    } finally {
      db.close()
    }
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
  if (typeof localStorage === 'undefined') return
  try {
    if (deckId) localStorage.setItem(ACTIVE_PREFIX + sessionKey, deckId)
    else localStorage.removeItem(ACTIVE_PREFIX + sessionKey)
  } catch { /* storage blocked */ }
}

export function deckExportName(deck: DeckDoc): string {
  const base = deck.title.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  return base || '演示文稿'
}

export function deckSlideLabel(deck: DeckDoc, index: number): string {
  const slide = deck.slides[index]
  return slide ? slideTitle(slide) : '空白幻灯片'
}
