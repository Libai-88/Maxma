/**
 * 素材库 IndexedDB 持久化。
 *
 * 只保存归一化后的 WorkbenchAsset；索引由 createdAt 排序在读取时完成。
 * IndexedDB 不可用时返回空列表/写入失败，由 store 保留内存态并提示用户。
 */
import type { WorkbenchAsset } from '@/types/assets'
import { normalizeAssetRecord } from './assetLibrary'

const DB_NAME = 'maxma-asset-library'
const DB_VERSION = 1
const STORE = 'assets'
export const libraryBackupStore = { name: STORE, open: openDatabase }

let databasePromise: Promise<IDBDatabase | null> | null = null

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
      if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE, { keyPath: 'id' })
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

export async function listStoredAssets(): Promise<WorkbenchAsset[]> {
  const database = await openDatabase()
  if (!database) return []
  try {
    const transaction = database.transaction(STORE, 'readonly')
    const request = transaction.objectStore(STORE).getAll()
    const raw = await requestToPromise<unknown[]>(request)
    if (!Array.isArray(raw)) return []
    return raw
      .map(normalizeAssetRecord)
      .filter((item): item is WorkbenchAsset => Boolean(item))
      .sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    return []
  }
}

export async function putStoredAsset(asset: WorkbenchAsset): Promise<boolean> {
  const database = await openDatabase()
  if (!database) return false
  try {
    const transaction = database.transaction(STORE, 'readwrite')
    transaction.objectStore(STORE).put(asset)
    return await transactionDone(transaction)
  } catch {
    return false
  }
}

export async function deleteStoredAsset(id: string): Promise<boolean> {
  const database = await openDatabase()
  if (!database) return false
  try {
    const transaction = database.transaction(STORE, 'readwrite')
    transaction.objectStore(STORE).delete(id)
    return await transactionDone(transaction)
  } catch {
    return false
  }
}
