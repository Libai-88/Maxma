/**
 * 设计画布持久化：项目与图片资源分开存。
 *
 * 项目只存元素元数据和 assetId，图片本体存 assets store；这样撤销快照
 * 不会把整张图复制几十份，刷新后也能恢复。IndexedDB 不可用时项目回退
 * localStorage；图片无法落库时写入直接失败，由调用方中止并提示，不会留下半成品。
 */
import type { DesignAsset, DesignProject } from '@/types/designCanvas'
import type { SyncStatus } from '@/types/runtime'
import { api } from '@/api'
import { normalizeDesignAsset, normalizeDesignProject } from './canvasModel'

const DB_NAME = 'maxma-design-canvas'
const DB_VERSION = 2
export const CANVAS_CACHE_SCHEMA_VERSION = 1
const PROJECT_STORE = 'projects'
const ASSET_STORE = 'assets'
export const canvasBackupStores = { projects: PROJECT_STORE, assets: ASSET_STORE, open: openDatabase }
const FALLBACK_PREFIX = 'maxmahere.design-canvas.v1:'

let databasePromise: Promise<IDBDatabase | null> | null = null

type CanvasCanonicalState = {
  revision: number
  project: DesignProject
}

const canonicalState = new Map<string, CanvasCanonicalState>()
const observedRevisions = new Map<string, number>()
const localOnly = new WeakSet<DesignProject>()
const deletedCanvasSessions = new Set<string>()
const deletionListeners = new Set<(key: string) => void>()
const canvasSyncStates = new Map<string, SyncStatus>()
const syncListeners = new Set<() => void>()
const pendingOfflineWrites = new Map<string, DesignProject>()

export function getCanvasSyncStatus(key: string): SyncStatus {
  return canvasSyncStates.get(key) ?? 'idle'
}

export function subscribeCanvasSyncStatus(listener: () => void): () => void {
  syncListeners.add(listener)
  return () => { syncListeners.delete(listener) }
}

function setCanvasSyncStatus(key: string, status: SyncStatus): void {
  if (!key || key === 'global' || canvasSyncStates.get(key) === status) return
  canvasSyncStates.set(key, status)
  for (const listener of syncListeners) listener()
}

export function isCanvasSessionDeleted(key: string): boolean {
  return deletedCanvasSessions.has(key)
}

export function subscribeCanvasDeletion(listener: (key: string) => void): () => void {
  deletionListeners.add(listener)
  return () => { deletionListeners.delete(listener) }
}

export function getCanvasRevision(key: string): number {
  return Math.max(observedRevisions.get(key) ?? -1, canonicalState.get(key)?.revision ?? -1)
}

export function observeCanvasRevision(key: string, revision: number): void {
  if (!isCanvasSessionDeleted(key)) observedRevisions.set(key, Math.max(getCanvasRevision(key), revision))
}

export function acceptCanvasProject(key: string, project: DesignProject, revision?: number): void {
  if (isCanvasSessionDeleted(key)) return
  localOnly.add(project)
  if (revision !== undefined) canonicalState.set(key, { revision, project })
  void persistCanvasProject(key, project)
}

const writeQueues = new Map<string, Promise<void>>()

type CanvasCanonicalCommit = { revision: number; featureDisabled?: never } | { featureDisabled: true; revision?: never }

function errorCode(error: unknown): unknown {
  return (error as { body?: { error?: { code?: unknown } } } | null)?.body?.error?.code
}

function isFeatureDisabled(error: unknown): boolean {
  return errorCode(error) === 'DOC_STORE_DISABLED'
}

function isDocumentMissing(error: unknown): boolean {
  return errorCode(error) === 'DOCUMENT_NOT_FOUND'
}

function sameProject(left: DesignProject | undefined, right: DesignProject): boolean {
  if (!left) return false
  try {
    return JSON.stringify(left) === JSON.stringify(right)
  } catch {
    return left === right
  }
}

function enqueueWrite<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(key) ?? Promise.resolve()
  const next = previous.then(task)
  const queued = next.then(() => {}, () => {}).finally(() => {
    if (writeQueues.get(key) === queued) writeQueues.delete(key)
  })
  writeQueues.set(key, queued)
  return next
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined'
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null)
  if (databasePromise) return databasePromise
  databasePromise = new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(PROJECT_STORE)) database.createObjectStore(PROJECT_STORE)
      if (!database.objectStoreNames.contains(ASSET_STORE)) database.createObjectStore(ASSET_STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
    request.onblocked = () => resolve(null)
  })
  return databasePromise
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    request.onsuccess = () => resolve(request.result ?? null)
    request.onerror = () => resolve(null)
  })
}

function transactionDone(transaction: IDBTransaction): Promise<boolean> {
  return new Promise((resolve) => {
    transaction.oncomplete = () => resolve(true)
    transaction.onerror = () => resolve(false)
    transaction.onabort = () => resolve(false)
  })
}

export function wrapCanvasCacheRecord(project: DesignProject, schemaVersion: number, revision: number | null) {
  return { ...project, schemaVersion, revision }
}

export function unwrapCanvasCacheRecord(raw: unknown): {
  project: DesignProject | null; schemaVersion: number; revision: number | null
} {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown> : null
  const version = record?.schemaVersion
  const revision = record?.revision
  return {
    project: record ? normalizeDesignProject(record) : null,
    schemaVersion: typeof version === 'number' && Number.isSafeInteger(version) && version > 0
      ? version : CANVAS_CACHE_SCHEMA_VERSION,
    revision: typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : null,
  }
}

function fallbackRead(key: string): DesignProject | null {
  try {
    const raw = localStorage.getItem(`${FALLBACK_PREFIX}${key}`)
    return raw ? unwrapCanvasCacheRecord(JSON.parse(raw)).project : null
  } catch {
    return null
  }
}

function fallbackWrite(key: string, record: ReturnType<typeof wrapCanvasCacheRecord>): void {
  try {
    localStorage.setItem(`${FALLBACK_PREFIX}${key}`, JSON.stringify(record))
  } catch {
    // 配额满或隐私模式：本次会话仍保存在内存里。
  }
}

export async function loadDesignProject(key: string): Promise<DesignProject | null> {
  if (isCanvasSessionDeleted(key)) return null
  await writeQueues.get(key)
  if (isCanvasSessionDeleted(key)) return null
  let stored = await readDesignProject(key)
  if (isCanvasSessionDeleted(key)) return null
  // 兼容旧键：会话没建立时，旧代码把草稿存在空串键下（`sessionId ?? 'global'`
  // 对 '' 不生效）。现在空会话统一成 'global'，得能读回那份草稿。
  if (!stored && key === 'global') stored = await readDesignProject('')
  if (key !== 'global') {
    try {
      const { document } = await api.getDocument('canvas', key)
      if (isCanvasSessionDeleted(key)) return null
      if (!Number.isSafeInteger(document.revision) || document.revision < 0) {
        throw new Error('画布文档缺少有效版本')
      }
      if (document.revision < getCanvasRevision(key)) {
        const accepted = canonicalState.get(key)
        if (accepted?.revision === getCanvasRevision(key)) return accepted.project
        return isCanvasSessionDeleted(key) ? null : stored
      }
      // A cached draft has no durable base revision; a newer clock does not make it safe to rebase.
      const project = normalizeDesignProject(document.payload)
      localOnly.add(project)
      canonicalState.set(key, { revision: document.revision, project })
      return project
    } catch {
      // Local drafts remain readable offline, but cannot adopt an unknown remote baseline.
      observeCanvasRevision(key, getCanvasRevision(key))
      canonicalState.delete(key)
    }
  }
  return isCanvasSessionDeleted(key) ? null : stored
}

async function readDesignProject(key: string): Promise<DesignProject | null> {
  const database = await openDatabase()
  if (!database) return fallbackRead(key)
  try {
    const transaction = database.transaction(PROJECT_STORE, 'readonly')
    const request = transaction.objectStore(PROJECT_STORE).get(key)
    const value = await requestToPromise<unknown>(request)
    const project = unwrapCanvasCacheRecord(value).project
    if (project) return project
  } catch {
    // 继续尝试本地回退。
  }
  return fallbackRead(key)
}

async function persistCanvasProject(key: string, project: DesignProject): Promise<boolean> {
  if (isCanvasSessionDeleted(key)) return false
  const revision = canonicalState.get(key)?.revision ?? getCanvasRevision(key)
  const record = wrapCanvasCacheRecord(project, CANVAS_CACHE_SCHEMA_VERSION, revision >= 0 ? revision : null)
  fallbackWrite(key, record)
  const database = await openDatabase()
  if (!database || isCanvasSessionDeleted(key)) return false
  try {
    const transaction = database.transaction(PROJECT_STORE, 'readwrite')
    transaction.objectStore(PROJECT_STORE).put(record, key)
    return transactionDone(transaction)
  } catch {
    return false
  }
}

export async function saveDesignProject(key: string, project: DesignProject): Promise<boolean> {
  if (isCanvasSessionDeleted(key)) return false
  if (localOnly.has(project)) return true
  const localSaved = persistCanvasProject(key, project)
  if (key === 'global') return localSaved
  setCanvasSyncStatus(key, 'pending')
  let outcome: SyncStatus = 'idle'
  const initialBase = canonicalState.get(key)
  try {
    await enqueueWrite(key, async () => {
      if (isCanvasSessionDeleted(key)) return
      const known = canonicalState.get(key)
      if (localOnly.has(project) || sameProject(known?.project, project)) return
      if (known && known !== initialBase && localOnly.has(known.project)) return
      if ((known?.revision ?? -1) < getCanvasRevision(key)) return
      const baseRevision = known?.revision ?? null
      if (baseRevision === null) {
        try {
          const { document } = await api.getDocument('canvas', key)
          // Discovering a remote revision does not establish that the draft was based on it.
          observeCanvasRevision(key, document.revision)
          outcome = 'pending'
          return
        } catch (error) {
          if (!isDocumentMissing(error)) throw error
        }
        if (getCanvasRevision(key) >= 0) return
      }
      if (isCanvasSessionDeleted(key)) return
      const saved = await api.putDocument(
        'canvas', key, project as unknown as Record<string, unknown>, baseRevision,
      )
      if (!isCanvasSessionDeleted(key) && saved.document.revision >= getCanvasRevision(key)) {
        canonicalState.set(key, { revision: saved.document.revision, project })
      }
    })
  } catch (error) {
    const revision = (error as { currentRevision?: number } | null)?.currentRevision
    if (errorCode(error) === 'DOCUMENT_CONFLICT' && revision !== undefined) {
      observeCanvasRevision(key, revision)
      outcome = 'conflict'
    } else {
      outcome = 'offline'
    }
    // Do not retry a stale draft against the winning revision.
  }
  if (!isCanvasSessionDeleted(key)) {
    if (outcome === 'offline') pendingOfflineWrites.set(key, project)
    else pendingOfflineWrites.delete(key)
    setCanvasSyncStatus(key, outcome)
  }
  return localSaved
}

/** 断网/重连恢复后重发该会话因离线未写入的最近草稿；无待同步草稿时立即返回。 */
export async function retryPendingCanvasWrites(sessionId: string): Promise<boolean> {
  const pending = pendingOfflineWrites.get(sessionId)
  if (!pending || isCanvasSessionDeleted(sessionId)) return false
  pendingOfflineWrites.delete(sessionId)
  await saveDesignProject(sessionId, pending)
  return getCanvasSyncStatus(sessionId) === 'idle'
}

/** Commit an agent/WS payload to the canonical session document before acknowledging it. */
export async function commitCanvasProject(
  key: string,
  project: DesignProject,
  baseUpdatedAt: number,
): Promise<CanvasCanonicalCommit> {
  if (key === 'global') throw new Error('画布命令需要有效会话')
  setCanvasSyncStatus(key, 'pending')
  try {
    const revision = await enqueueWrite(key, async () => {
      if (isCanvasSessionDeleted(key)) throw new Error('会话已删除')
      let baseRevision: number | null = null
      try {
        const { document } = await api.getDocument('canvas', key)
        if (document.updatedAt !== baseUpdatedAt) {
          throw new Error('画布已被其他编辑更新，请先读取最新内容再重试')
        }
        if (!Number.isSafeInteger(document.revision) || document.revision < 0) {
          throw new Error('画布文档缺少有效版本')
        }
        baseRevision = document.revision
      } catch (error) {
        if (!isDocumentMissing(error)) throw error
      }
      if (isCanvasSessionDeleted(key)) throw new Error('会话已删除')
      if ((baseRevision ?? -1) < getCanvasRevision(key)) {
        throw new Error('画布已被其他编辑更新，请先读取最新内容再重试')
      }
      const saved = await api.putDocument(
        'canvas', key, project as unknown as Record<string, unknown>, baseRevision,
      )
      if (isCanvasSessionDeleted(key)) throw new Error('会话已删除')
      if (!Number.isSafeInteger(saved.document.revision) || saved.document.revision < 0) {
        throw new Error('画布文档回执缺少有效版本')
      }
      return saved.document.revision
    })
    setCanvasSyncStatus(key, 'idle')
    return { revision }
  } catch (error) {
    if (isCanvasSessionDeleted(key)) throw new Error('会话已删除')
    if (isFeatureDisabled(error)) {
      setCanvasSyncStatus(key, 'idle')
      return { featureDisabled: true }
    }
    setCanvasSyncStatus(key, errorCode(error) === 'DOCUMENT_CONFLICT' || String((error as Error)?.message || '').includes('已被其他编辑') ? 'conflict' : 'offline')
    throw error
  }
}

export async function deleteSessionCanvasCache(key: string): Promise<void> {
  if (!key || key === 'global') return
  deletedCanvasSessions.add(key)
  canonicalState.delete(key)
  observedRevisions.delete(key)
  pendingOfflineWrites.delete(key)
  setCanvasSyncStatus(key, 'idle')
  for (const listener of deletionListeners) listener(key)
  try {
    localStorage.removeItem(`${FALLBACK_PREFIX}${key}`)
  } catch { /* Browser storage may be unavailable. */ }
  const database = await openDatabase()
  if (!database) return
  try {
    const transaction = database.transaction(PROJECT_STORE, 'readwrite')
    transaction.objectStore(PROJECT_STORE).delete(key)
    await transactionDone(transaction)
  } catch { /* Cache invalidation is best effort. */ }
}

export async function loadDesignAsset(id: string): Promise<DesignAsset | null> {
  const database = await openDatabase()
  if (!database) return null
  try {
    const transaction = database.transaction(ASSET_STORE, 'readonly')
    const request = transaction.objectStore(ASSET_STORE).get(id)
    const value = await requestToPromise<unknown>(request)
    return value ? normalizeDesignAsset(value) : null
  } catch {
    return null
  }
}

export async function saveDesignAsset(asset: DesignAsset): Promise<boolean> {
  const database = await openDatabase()
  if (!database) return false
  try {
    const transaction = database.transaction(ASSET_STORE, 'readwrite')
    transaction.objectStore(ASSET_STORE).put(asset, asset.id)
    return await transactionDone(transaction)
  } catch {
    return false
  }
}
