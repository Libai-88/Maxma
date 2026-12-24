/**
 * 消费素材库投递队列：目标面板就绪后处理属于当前会话的待投递素材。
 *
 * 用 ref 保存最新的 settle 回调，避免面板每次渲染都重复触发；同一投递 id 在
 * Promise 完成前只处理一次，完成或失败后从队列移除。
 */
import { useEffect, useLayoutEffect, useRef } from 'react'

import { useAssetStore } from '@/stores/assets'
import type { AssetDeliveryTarget, PaneInsertContent } from '@/types/assets'

export type AssetDeliverySettle = (content: PaneInsertContent, isCurrent: () => boolean) => Promise<boolean> | boolean

const inFlight = new Set<string>()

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
  const settleRef = useRef(settle)
  const scopeRef = useRef<object | null>(null)
  useLayoutEffect(() => { settleRef.current = settle }, [settle])
  useLayoutEffect(() => {
    scopeRef.current = ready ? {} : null
    return () => { scopeRef.current = null }
  }, [target, sessionKey, ready])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const scope = scopeRef.current
    if (!ready || !scope) return
    const next = deliveries.find((delivery) => delivery.target === target && delivery.sessionKey === sessionKey)
    if (!next || inFlight.has(next.id) || (!next.materialId && !loaded)) return
    const asset = items.find((item) => item.id === next.assetId)
    const content = next.materialId ? { ...next.content, materialId: next.materialId } : asset?.kind === 'image' && asset.dataUrl
      ? { ...asset, kind: 'image' as const, dataUrl: asset.dataUrl }
      : null
    const isCurrent = () => scopeRef.current === scope
    inFlight.add(next.id)
    void Promise.resolve()
      .then(() => (content && isCurrent() ? settleRef.current(content, isCurrent) : false))
      .catch(() => false)
      .finally(() => {
        inFlight.delete(next.id)
        complete(next.id)
      })
  }, [deliveries, items, ready, loaded, target, sessionKey, complete])
}
