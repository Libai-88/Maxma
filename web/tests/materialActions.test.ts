import { afterEach, describe, expect, test } from 'bun:test'

import type { SessionMaterial } from '../src/api/materials.ts'
import { MAX_CONTEXT_TEXT, contextItemToRef, mergeContextItems, normalizeContextItem } from '../src/context/contextItems.ts'
import { deliverMaterial, materialToContextItem } from '../src/lib/materialActions.ts'
import { useAssetStore } from '../src/stores/assets.ts'
import { useWorkbenchStore } from '../src/stores/workbench.ts'

const text: SessionMaterial = {
  id: 'mat_text', sessionId: 'session-1', kind: 'text', title: '调研摘要', summary: '',
  source: 'https://example.com/report', content: '两条发现\n下一行', bytes: 22, createdAt: 1,
}
const image: SessionMaterial = {
  ...text, id: 'mat_image', kind: 'image', title: '配图', content: 'data:image/png;base64,AAAA',
}
const active = () => true

const workbench = useWorkbenchStore.getState()
afterEach(() => {
  useAssetStore.setState({ deliveries: [] })
  useWorkbenchStore.setState(workbench)
})

describe('材料投递', () => {
  test('图文发往会话画布，文字发往演示，不写入素材库', async () => {
    const items = useAssetStore.getState().items
    await deliverMaterial(image, 'canvas', text.sessionId, active)
    await deliverMaterial(text, 'canvas', text.sessionId, active)
    await deliverMaterial(text, 'deck', text.sessionId, active)
    await deliverMaterial(text, 'deck', text.sessionId, active)
    expect(useAssetStore.getState().deliveries).toMatchObject([
      { materialId: image.id, target: 'canvas', sessionKey: text.sessionId, content: { kind: 'image', name: image.title, dataUrl: image.content } },
      { materialId: text.id, target: 'canvas', sessionKey: text.sessionId, content: { kind: 'text', name: text.title, text: text.content } },
      { materialId: text.id, target: 'deck', sessionKey: text.sessionId, content: { kind: 'text', name: text.title, text: text.content } },
    ])
    expect(useAssetStore.getState().items).toBe(items)
    expect(useWorkbenchStore.getState()).toMatchObject({ isOpen: true, sessionTabs: { [text.sessionId]: 'deck' } })
  })

  test('拒绝错误会话、非法图片和空白文字材料，不切换面板', async () => {
    await expect(deliverMaterial(text, 'canvas', 'session-2', active)).rejects.toThrow('不属于当前会话')
    await expect(deliverMaterial({ ...text, sessionId: 'bad session' }, 'deck', 'bad session', active)).rejects.toThrow('无法将材料投递')
    await expect(deliverMaterial({ ...image, content: 'https://example.com/remote.png' }, 'deck', text.sessionId, active)).rejects.toThrow('不是可插入的图片')
    await expect(deliverMaterial({ ...text, content: ' ' }, 'chat', text.sessionId, active)).rejects.toThrow('只有非空文字')
    await expect(deliverMaterial(text, 'deck', text.sessionId, () => false)).resolves.toBeUndefined()
    expect(useAssetStore.getState().deliveries).toHaveLength(0)
    expect(useWorkbenchStore.getState().sessionTabs).toBe(workbench.sessionTabs)
  })

  test('图片材料可直接作为图片引用发到对话输入框', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const events: CustomEvent[] = []
    const fakeWindow = { dispatchEvent: (event: Event) => { events.push(event as CustomEvent); return true } }
    Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow })
    try {
      await deliverMaterial(image, 'chat', text.sessionId, active)
      expect(events).toHaveLength(1)
      expect(events[0]?.type).toBe('maxma:add-image-ref')
      expect(events[0]?.detail).toEqual({ dataUrl: image.content, label: image.title, sessionId: text.sessionId })
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'window', descriptor)
      else Reflect.deleteProperty(globalThis, 'window')
    }
  })

  test('演示图片使用原尺寸信息；解码期间切换会话则不投递', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Image')
    class TestImage {
      naturalWidth = 120
      naturalHeight = 60
      onload?: () => void
      set src(_: string) { queueMicrotask(() => this.onload?.()) }
    }
    Object.defineProperty(globalThis, 'Image', { configurable: true, value: TestImage })
    try {
      let sameSession = true
      const pending = deliverMaterial(image, 'deck', text.sessionId, () => sameSession)
      sameSession = false
      await pending
      expect(useAssetStore.getState().deliveries).toHaveLength(0)
      await deliverMaterial(image, 'deck', text.sessionId, active)
      expect(useAssetStore.getState().deliveries).toMatchObject([
        { sessionKey: text.sessionId, target: 'deck', content: { kind: 'image', width: 120, height: 60, dataUrl: image.content } },
      ])
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'Image', descriptor)
      else Reflect.deleteProperty(globalThis, 'Image')
    }
  })

  test('长文字遵循编辑器长度限制，带截断标记', async () => {
    const longText = { ...text, content: '长'.repeat(21_000) }
    await deliverMaterial(longText, 'canvas', text.sessionId, active)
    await deliverMaterial(longText, 'deck', text.sessionId, active)
    const lengths = useAssetStore.getState().deliveries.map((delivery) => {
      if (!delivery.materialId || delivery.content.kind !== 'text') throw new Error('应投递文字材料')
      expect(delivery.content.text).toEndWith('（材料正文已截断）')
      return delivery.content.text.length
    })
    expect(lengths).toEqual([20_000, 8_000])
  })
})

describe('材料对话上下文', () => {
  test('保留标题、来源、正文和会话，不接收图片或其他会话的文字', () => {
    const item = materialToContextItem(text, text.sessionId)!
    expect(item).toMatchObject({ kind: 'session-material', sessionId: text.sessionId, label: text.title, text: text.content })
    const ref = contextItemToRef(item)
    expect(ref).toMatchObject({ type: 'context', label: text.title })
    expect('text' in ref && ref.text).toContain(`材料来源：${text.source}\n\n${text.content}`)
    expect(materialToContextItem(text, 'session-2')).toBeNull()
    expect(materialToContextItem(image, text.sessionId)).toBeNull()
    expect(materialToContextItem({ ...text, content: ' ' }, text.sessionId)).toBeNull()
  })

  test('限制上下文长度，恢复草稿后仍可去重', () => {
    const longText = { ...text, content: '📝'.repeat(MAX_CONTEXT_TEXT) }
    const item = materialToContextItem(longText, text.sessionId)!
    const restored = normalizeContextItem(item, text.sessionId)!
    expect(item.text!.length).toBeLessThanOrEqual(MAX_CONTEXT_TEXT)
    expect(item.text).toEndWith('（材料正文已截断）')
    expect(mergeContextItems([restored], materialToContextItem(longText, text.sessionId))).toHaveLength(1)
  })
})
