import { describe, expect, test } from 'bun:test'

import {
  assetExtension,
  assetSendTargets,
  assetSourceShort,
  buildUnifiedLibraryItems,
  filterUnifiedLibraryItems,
  guessAssetMime,
  isDeliverableImage,
  normalizeAssetRecord,
  normalizeDeliveryRecord,
} from '../src/lib/assetLibrary.ts'
import { useAssetStore, normalizeAssetDeliverySessionKey } from '../src/stores/assets.ts'
import type { WorkbenchAsset } from '../src/types/assets.ts'

const base = {
  version: 1,
  id: 'asset-1',
  kind: 'image',
  name: '截图.png',
  mime: 'image/png',
  sourceKind: 'browser',
  sourceLabel: '网页截图 · example.com',
  createdAt: 1_700_000_000_000,
  dataUrl: 'data:image/png;base64,AAAA',
  width: 1200,
  height: 800,
}

describe('素材记录校验', () => {
  test('合法图片记录保留来源与尺寸', () => {
    const record = normalizeAssetRecord(base)
    expect(record).toEqual({
      version: 1,
      id: 'asset-1',
      kind: 'image',
      name: '截图.png',
      mime: 'image/png',
      sourceKind: 'browser',
      sourceLabel: '网页截图 · example.com',
      createdAt: 1_700_000_000_000,
      dataUrl: 'data:image/png;base64,AAAA',
      width: 1200,
      height: 800,
    })
  })

  test('图片必须有 dataUrl，文件必须有路径或地址', () => {
    expect(normalizeAssetRecord({ ...base, dataUrl: 'https://example.com/a.png' })).toBeNull()
    expect(normalizeAssetRecord({ ...base, kind: 'file', name: 'a.pdf' })).toBeNull()
    expect(normalizeAssetRecord({
      ...base,
      kind: 'file',
      name: 'a.pdf',
      mime: 'application/pdf',
      dataUrl: undefined,
      path: '/tmp/a.pdf',
    })).toMatchObject({ kind: 'file', path: '/tmp/a.pdf' })
  })

  test('未知来源、空名称与超长 dataUrl 被拒绝', () => {
    expect(normalizeAssetRecord({ ...base, sourceKind: 'unknown' })).toBeNull()
    expect(normalizeAssetRecord({ ...base, name: '   ' })).toBeNull()
    expect(normalizeAssetRecord({ ...base, dataUrl: `data:image/png;base64,${'A'.repeat(8_000_000)}` })).toBeNull()
  })

  test('投递记录校验目标与会话', () => {
    expect(normalizeDeliveryRecord({
      id: 'd1',
      assetId: 'asset-1',
      target: 'deck',
      sessionKey: 's-1',
      createdAt: 1,
    })).toEqual({ id: 'd1', assetId: 'asset-1', target: 'deck', sessionKey: 's-1', createdAt: 1 })
    expect(normalizeDeliveryRecord({ id: 'd1', assetId: 'asset-1', target: 'chat', sessionKey: 's-1', createdAt: 1 })).toBeNull()
  })
})

describe('素材发送能力', () => {
  test('图片可发对话、画布、演示；带路径时可定位文件', () => {
    const asset = normalizeAssetRecord({ ...base, path: '/tmp/shot.png' }) as WorkbenchAsset
    expect(isDeliverableImage(asset)).toBe(true)
    expect(assetSendTargets(asset)).toEqual({ chat: true, canvas: true, deck: true, reveal: true, external: true })
  })

  test('普通文件只能发对话或按路径定位', () => {
    const asset = normalizeAssetRecord({
      ...base,
      kind: 'file',
      name: '报告.pdf',
      mime: 'application/pdf',
      dataUrl: undefined,
      path: '/tmp/报告.pdf',
    }) as WorkbenchAsset
    expect(assetSendTargets(asset)).toEqual({ chat: true, canvas: false, deck: false, reveal: true, external: true })
  })

  test('扩展名、MIME 与来源短名', () => {
    expect(assetExtension('Deck.FINAL.PPTX')).toBe('pptx')
    expect(guessAssetMime('slides.pptx')).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation')
    expect(assetSourceShort('browser')).toBe('网页')
    expect(assetSourceShort('canvas')).toBe('画布')
  })
})

describe('素材投递队列', () => {
  test('非法会话键归一为 global，重复投递去重，完成后移除', () => {
    expect(normalizeAssetDeliverySessionKey('')).toBe('global')
    expect(normalizeAssetDeliverySessionKey('abc_123-X')).toBe('abc_123-X')
    const store = useAssetStore.getState()
    const asset: WorkbenchAsset = {
      version: 1,
      id: 'queue-asset',
      kind: 'image',
      name: 'a.png',
      mime: 'image/png',
      sourceKind: 'canvas',
      sourceLabel: '画布 · 海报',
      createdAt: 10,
      dataUrl: 'data:image/png;base64,AAAA',
    }
    useAssetStore.setState({ items: [asset], loaded: true, deliveries: [] })
    const first = store.queueDelivery(asset.id, 'canvas', 'session-1')
    const duplicate = store.queueDelivery(asset.id, 'canvas', 'session-1')
    const deck = store.queueDelivery(asset.id, 'deck', 'session-1')
    const fallback = store.queueDelivery(asset.id, 'canvas', 'bad session!')
    expect(first).toBeTruthy()
    expect(duplicate).toBe(first)
    expect(deck).not.toBe(first)
    expect(fallback).toBeTruthy()
    expect(useAssetStore.getState().deliveries).toHaveLength(3)
    expect(useAssetStore.getState().deliveries.find((item) => item.id === fallback)?.sessionKey).toBe('global')
    store.completeDelivery(first!)
    expect(useAssetStore.getState().deliveries.some((item) => item.id === first)).toBe(false)
    expect(store.queueDelivery('missing-asset', 'canvas', 'session-1')).toBeNull()
    useAssetStore.setState({ items: [], deliveries: [] })
  })
})


describe('统一资料列表', () => {
  const materials = [
    { id: 'm1', sessionId: 's1', kind: 'text' as const, title: '调研摘要', summary: '核心结论', source: 'https://example.com/a', bytes: 120, createdAt: 300 },
    { id: 'm2', sessionId: 's1', kind: 'image' as const, title: '配图.png', summary: '', source: 'https://img.example.com', bytes: 300, createdAt: 100 },
  ]
  const assets = [
    normalizeAssetRecord({ ...base, id: 'a1', name: '收藏.png', createdAt: 200 })!,
    normalizeAssetRecord({ version: 1, id: 'a2', kind: 'file', name: '报告.pdf', mime: 'application/pdf', sourceKind: 'files', sourceLabel: '文件 · 工作区', createdAt: 400, path: 'D:/ws/报告.pdf', size: 1024 })!,
  ]

  test('合并两个来源并按时间倒序，作用域过滤清晰', () => {
    const all = buildUnifiedLibraryItems(assets, materials)
    expect(all.map((item) => item.key)).toEqual(['asset:a2', 'material:m1', 'asset:a1', 'material:m2'])
    expect(filterUnifiedLibraryItems(all, 'session', 'all', '').map((item) => item.id)).toEqual(['m1', 'm2'])
    expect(filterUnifiedLibraryItems(all, 'saved', 'all', '').map((item) => item.id)).toEqual(['a2', 'a1'])
  })

  test('统一搜索覆盖标题、摘要、来源与文件路径，类型筛选跨来源生效', () => {
    const all = buildUnifiedLibraryItems(assets, materials)
    expect(filterUnifiedLibraryItems(all, 'all', 'all', 'example.com').map((item) => item.id)).toEqual(['m1', 'a1', 'm2'])
    expect(filterUnifiedLibraryItems(all, 'all', 'all', '报告.pdf')).toHaveLength(1)
    expect(filterUnifiedLibraryItems(all, 'all', 'all', 'D:/ws')).toHaveLength(1)
    expect(filterUnifiedLibraryItems(all, 'all', 'image', '').map((item) => item.id)).toEqual(['a1', 'm2'])
    expect(filterUnifiedLibraryItems(all, 'session', 'image', '')).toHaveLength(1)
  })
})
