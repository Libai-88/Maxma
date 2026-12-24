/**
 * 工作台素材库状态（zustand 单例）。
 *
 * 列表与 IndexedDB 对账；待投递队列只在内存里保存，由画布/演示面板消费。
 * 素材从库内取用；会话材料仅将本次插入内容放入队列，不写入素材库。
 */
import { create } from 'zustand'

import { MAX_ASSET_ITEMS, normalizeAssetRecord } from '@/lib/assetLibrary'
import { deleteStoredAsset, listStoredAssets, putStoredAsset } from '@/lib/assetStorage'
import type { AssetDelivery, AssetDeliveryTarget, PaneInsertContent, WorkbenchAsset } from '@/types/assets'
import { generateUUID } from '@/utils/env'

const MAX_DELIVERIES = 20

export function normalizeAssetDeliverySessionKey(sessionId: unknown): string {
  return typeof sessionId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(sessionId)
    ? sessionId
    : 'global'
}

interface AssetState {
  items: WorkbenchAsset[]
  loaded: boolean
  loading: boolean
  /** 最近一次写入 IndexedDB 是否成功；失败时素材仍可在本次会话使用。 */
  persisted: boolean
  deliveries: AssetDelivery[]
  load: (force?: boolean) => Promise<void>
  upsert: (asset: WorkbenchAsset) => Promise<void>
  remove: (id: string) => Promise<void>
  queueDelivery: (assetId: string, target: AssetDeliveryTarget, sessionKey: string) => string | null
  queueMaterialDelivery: (materialId: string, content: PaneInsertContent, target: AssetDeliveryTarget, sessionId: string) => string | null
  completeDelivery: (id: string) => void
}

let loadPromise: Promise<void> | null = null

export const useAssetStore = create<AssetState>()((set, get) => {
  async function load(force = false): Promise<void> {
    if (get().loaded && !force) return
    if (loadPromise) return loadPromise
    set({ loading: true })
    loadPromise = (async () => {
      try {
        const items = await listStoredAssets()
        set({ items, loaded: true, loading: false })
      } finally {
        loadPromise = null
      }
    })()
    return loadPromise
  }

  async function upsert(asset: WorkbenchAsset): Promise<void> {
    if (!get().loaded) await load()
    const normalized = normalizeAssetRecord(asset)
    if (!normalized) return
    const current = get().items
    const existingIndex = normalized.sourceKey
      ? current.findIndex((item) => item.sourceKey === normalized.sourceKey)
      : current.findIndex((item) => item.id === normalized.id)
    let next: WorkbenchAsset[]
    let trimmed: WorkbenchAsset[]
    if (existingIndex >= 0) {
      const replaced = current.map((item, index) => (index === existingIndex ? normalized : item))
      next = replaced
      trimmed = []
    } else {
      const merged = [normalized, ...current]
      next = merged.slice(0, MAX_ASSET_ITEMS)
      trimmed = merged.slice(MAX_ASSET_ITEMS)
    }
    next = [...next].sort((a, b) => b.createdAt - a.createdAt)
    set({ items: next })
    const ok = await putStoredAsset(normalized)
    for (const item of trimmed) void deleteStoredAsset(item.id)
    set({ persisted: ok })
  }

  async function remove(id: string): Promise<void> {
    set({ items: get().items.filter((item) => item.id !== id) })
    await deleteStoredAsset(id)
  }

  function queue(
    source: { assetId: string } | { materialId: string; content: PaneInsertContent },
    target: AssetDeliveryTarget,
    sessionKey: string,
  ): string {
    const existing = get().deliveries.find((item) => (
      item.target === target && item.sessionKey === sessionKey
      && ('assetId' in source ? item.assetId === source.assetId : item.materialId === source.materialId)
    ))
    if (existing) return existing.id
    const delivery: AssetDelivery = { id: generateUUID(), ...source, target, sessionKey, createdAt: Date.now() }
    set({ deliveries: [...get().deliveries, delivery].slice(-MAX_DELIVERIES) })
    return delivery.id
  }

  function queueDelivery(assetId: string, target: AssetDeliveryTarget, sessionKey: string): string | null {
    if (!get().items.some((item) => item.id === assetId)) return null
    return queue({ assetId }, target, normalizeAssetDeliverySessionKey(sessionKey))
  }

  function queueMaterialDelivery(materialId: string, content: PaneInsertContent, target: AssetDeliveryTarget, sessionId: string): string | null {
    if (!materialId || !sessionId || normalizeAssetDeliverySessionKey(sessionId) !== sessionId) return null
    return queue({ materialId, content }, target, sessionId)
  }

  function completeDelivery(id: string): void {
    if (!get().deliveries.some((item) => item.id === id)) return
    set({ deliveries: get().deliveries.filter((item) => item.id !== id) })
  }

  return {
    items: [],
    loaded: false,
    loading: false,
    persisted: true,
    deliveries: [],
    load,
    upsert,
    remove,
    queueDelivery,
    queueMaterialDelivery,
    completeDelivery,
  }
})
