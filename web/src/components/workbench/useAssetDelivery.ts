/**
 * 消费素材库投递队列：目标面板就绪后处理属于当前会话的待投递素材。
 *
 * 用 ref 保存最新的 settle 回调，避免面板每次渲染都重复触发；同一投递 id 在
 * Promise 完成前只处理一次，完成或失败后从队列移除。
 */
import { useEffect, useRef } from 'react'

import { useAssetStore } from '@/stores/assets'
import type { AssetDeliveryTarget, WorkbenchAsset } from '@/types/assets'

export type AssetDeliverySettle = (asset: WorkbenchAsset, deliveryId: string) => Promise<boolean> | boolean

export function useAssetDelivery(
  target: AssetDeliveryTarget,
  sessionKey: string,
  ready: boolean,
  settle: AssetDeliverySettle,
): void {
  const deliveries = useAssetStore((state) => state.deliveries)
  const items = useAssetStore((state) => state.items)
  const loaded = useAssetStore((state) => state.loaded)
  const load = useAssetStore((state) => state.load)
  const complete = useAssetStore((state) => state.completeDelivery)
  const inFlight = useRef(new Set<string>())
  const settleRef = useRef(settle)
  settleRef.current = settle

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!ready || !loaded) return
    const next = deliveries.find((delivery) => (
      delivery.target === target
      && delivery.sessionKey === sessionKey
      && !inFlight.current.has(delivery.id)
    ))
    if (!next) return
    const asset = items.find((item) => item.id === next.assetId)
    inFlight.current.add(next.id)
    void Promise.resolve()
      .then(() => (asset ? settleRef.current(asset, next.id) : false))
      .catch(() => false)
      .finally(() => {
        inFlight.current.delete(next.id)
        complete(next.id)
      })
  }, [deliveries, items, ready, loaded, target, sessionKey, complete])
}
