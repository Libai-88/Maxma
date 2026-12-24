import type { SessionMaterial } from '@/api/materials'
import { emitContextItem } from '@/context/contextBus'
import { MAX_CONTEXT_TEXT, normalizeContextItem } from '@/context/contextItems'
import { useAssetStore } from '@/stores/assets'
import { useWorkbenchStore } from '@/stores/workbench'
import type { AssetDeliveryTarget, PaneInsertContent } from '@/types/assets'
import { prepareAssetImage } from './assetImage'

export type MaterialDeliveryTarget = AssetDeliveryTarget | 'chat'

function clipMaterialText(text: string, limit: number): string {
  if (text.length <= limit) return text
  const suffix = '\n…（材料正文已截断）'
  const prefix = text.slice(0, limit - suffix.length).replace(/[\uD800-\uDBFF]$/, '')
  return prefix + suffix
}

export function materialToContextItem(material: SessionMaterial, sessionId: string) {
  if (!sessionId || material.sessionId !== sessionId || material.kind !== 'text' || !material.content.trim()) return null
  return normalizeContextItem({
    kind: 'session-material',
    label: material.title,
    text: clipMaterialText(material.content, MAX_CONTEXT_TEXT),
    meta: { 材料编号: material.id, ...(material.source ? { 材料来源: material.source } : {}) },
  }, sessionId)
}

export async function deliverMaterial(
  material: SessionMaterial,
  target: MaterialDeliveryTarget,
  sessionId: string,
  isCurrent: () => boolean,
): Promise<void> {
  if (!isCurrent()) return
  if (!sessionId || material.sessionId !== sessionId) throw new Error('材料不属于当前会话')
  if (target === 'chat') {
    if (material.kind === 'image') {
      if (!/^data:image\/[a-z0-9.+-]+;base64,/i.test(material.content)) throw new Error('材料不是可插入的图片')
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('maxma:add-image-ref', {
          detail: { dataUrl: material.content, label: material.title, sessionId },
        }))
      }
      return
    }
    const item = materialToContextItem(material, sessionId)
    if (!item) throw new Error('只有非空文字材料可以加入对话')
    emitContextItem(item)
    return
  }

  const name = material.title
  let content: PaneInsertContent
  if (material.kind === 'text') {
    if (!material.content.trim()) throw new Error('没有可插入的文字')
    content = { kind: 'text', name, text: clipMaterialText(material.content, target === 'canvas' ? 20_000 : 8_000), materialId: material.id }
  } else {
    const mime = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(material.content)?.[1]
    if (!mime) throw new Error('材料不是可插入的图片')
    content = target === 'deck'
      ? { kind: 'image', name, ...await prepareAssetImage(material.content), materialId: material.id }
      : { kind: 'image', name, mime, dataUrl: material.content, materialId: material.id }
  }
  if (!isCurrent()) return
  if (!useAssetStore.getState().queueMaterialDelivery(material.id, content, target, sessionId)) {
    throw new Error('无法将材料投递到当前会话')
  }
  const workbench = useWorkbenchStore.getState()
  workbench.open()
  workbench.setTab(target, sessionId)
}
