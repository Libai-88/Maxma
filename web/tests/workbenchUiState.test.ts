import { describe, expect, test } from 'bun:test'

import { parseWorkspaceUiState, readWorkspaceUiState, useWorkbenchStore } from '../src/stores/workbench.ts'
import { DEFAULT_PANE_ORDER, normalizeSplitLayouts } from '../src/lib/windowLayout.ts'

const DEFAULT_LAYOUTS = normalizeSplitLayouts(null)

describe('Workbench UI 状态迁移', () => {
  test('v2 键优先，合法 tab/宽度/最大化原样恢复', () => {
    const state = readWorkspaceUiState({
      getItem: (key) => key === 'maxmahere.workbench-ui.v2'
        ? JSON.stringify({ isOpen: true, activeTab: 'files', width: 404, maximized: true })
        : JSON.stringify({ isOpen: true, activeTab: 'canvas', width: 500 }),
    })
    expect(state).toEqual({
      isOpen: true,
      activeTab: 'files',
      width: 404,
      maximized: true,
      splitLayouts: DEFAULT_LAYOUTS,
      paneOrder: [...DEFAULT_PANE_ORDER],
      sessionTabs: {},
    })
  })

  test('v2 缺失时读旧 v1 键', () => {
    const state = readWorkspaceUiState({
      getItem: (key) => key === 'maxmahere.canvas-ui-state.v1'
        ? JSON.stringify({ isOpen: true, activeTab: 'canvas' })
        : null,
    })
    expect(state.isOpen).toBe(true)
    expect(state.activeTab).toBe('canvas')
    expect(state.width).toBe(380)
  })

  test('未知 tab、损坏 JSON、false 值都回退到安全默认', () => {
    const fallback = {
      isOpen: false,
      activeTab: 'reasoning' as const,
      width: 380,
      maximized: false,
      splitLayouts: DEFAULT_LAYOUTS,
      paneOrder: [...DEFAULT_PANE_ORDER],
      sessionTabs: {},
    }
    expect(parseWorkspaceUiState({ isOpen: 'yes', activeTab: 'terminal' })).toEqual(fallback)
    expect(readWorkspaceUiState({ getItem: () => '{broken' })).toEqual(fallback)
    expect(readWorkspaceUiState(null)).toEqual(fallback)
  })

  test('分栏布局与面板顺序旧数据回退，新数据按边界归一化', () => {
    const state = parseWorkspaceUiState({
      splitLayouts: {
        files: { mode: 'secondary', ratio: 999 },
        changes: { mode: 'bad', ratio: 1 },
        commands: { mode: 'primary', ratio: Number.NaN },
      },
      paneOrder: ['files', 'files', 'unknown', 'browser'],
    })
    expect(state.splitLayouts.files).toEqual({ mode: 'secondary', ratio: 82 })
    expect(state.splitLayouts.changes).toEqual({ mode: 'split', ratio: 18 })
    expect(state.splitLayouts.commands).toEqual({ mode: 'primary', ratio: 36 })
    expect(state.paneOrder.slice(0, 2)).toEqual(['files', 'browser'])
    expect(state.paneOrder).toContain('reasoning')
    expect(new Set(state.paneOrder).size).toBe(DEFAULT_PANE_ORDER.length)
  })

  test('v3 sessionTabs 持久化、回读归一化与危险键过滤', () => {
    const parsed = parseWorkspaceUiState({
      version: 3,
      isOpen: true,
      activeTab: 'deck',
      sessionTabs: { s1: 'deck', s2: 'materials', bad: 'not-a-tab', __proto__: 'deck' },
    })
    expect(parsed.sessionTabs).toEqual({ s1: 'deck', s2: 'materials' })

    const many = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`sess-${i}`, 'files']))
    expect(Object.keys(parseWorkspaceUiState({ sessionTabs: many }).sessionTabs ?? {})).toHaveLength(32)
  })

  test('setTab 写入 version:3 与 sessionTabs，重新读取后不丢失', () => {
    const cache = new Map<string, string>()
    const fakeStorage = {
      get length() { return cache.size },
      key: (i: number) => [...cache.keys()][i] ?? null,
      getItem: (k: string) => cache.get(k) ?? null,
      setItem: (k: string, v: string) => { cache.set(k, String(v)) },
      removeItem: (k: string) => { cache.delete(k) },
    }
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: fakeStorage })
    try {
      useWorkbenchStore.getState().setTab('deck', 'sess-persist-r15')
      const storedRaw = cache.get('maxmahere.workbench-ui.v2')
      expect(storedRaw).toBeTruthy()
      const stored = JSON.parse(storedRaw!)
      expect(stored.version).toBe(3)
      expect(stored.sessionTabs['sess-persist-r15']).toBe('deck')
      expect(stored.allTurns).toBeUndefined()
      expect(stored.recentEvents).toBeUndefined()

      const restored = readWorkspaceUiState(fakeStorage)
      expect(restored.sessionTabs?.['sess-persist-r15']).toBe('deck')
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor)
      else delete (globalThis as { localStorage?: unknown }).localStorage
    }
  })

  test('宽度按 320–860 夹紧，NaN 回落默认', () => {
    expect(parseWorkspaceUiState({ width: 100 }).width).toBe(320)
    expect(parseWorkspaceUiState({ width: 9999 }).width).toBe(860)
    expect(parseWorkspaceUiState({ width: 404.4 }).width).toBe(404)
    expect(parseWorkspaceUiState({ width: Number.NaN }).width).toBe(380)
    expect(parseWorkspaceUiState({ width: '404' }).width).toBe(380)
  })

  test('窗口仓库：分栏模式、面板顺序与浮窗矩形更新', () => {
    useWorkbenchStore.setState({
      isOpen: true,
      maximized: false,
      splitLayouts: normalizeSplitLayouts(null),
      paneOrder: [...DEFAULT_PANE_ORDER],
      floatingPane: null,
    })
    const store = useWorkbenchStore.getState()
    store.setSplitMode('files', 'secondary')
    store.setSplitRatio('files', 50)
    expect(useWorkbenchStore.getState().splitLayouts.files).toEqual({ mode: 'secondary', ratio: 50 })
    store.reorderPane('files', 'browser')
    const order = useWorkbenchStore.getState().paneOrder
    expect(order.indexOf('files')).toBeGreaterThan(order.indexOf('browser'))
    store.floatPane('files', { x: 20, y: 30, width: 500, height: 400 })
    store.setFloatingRect({ x: 40, y: 50, width: 520, height: 420 })
    expect(useWorkbenchStore.getState().floatingPane).toEqual({
      tab: 'files',
      rect: { x: 40, y: 50, width: 520, height: 420 },
    })
    store.dockFloatingPane()
    expect(useWorkbenchStore.getState().floatingPane).toBeNull()
  })
})


describe('旧「素材」面板状态迁移', () => {
  test('持久化的 activeTab / sessionTabs = assets 归并到资料面板 materials', async () => {
    const { parseWorkspaceUiState } = await import('../src/stores/workbench.ts')
    const parsed = parseWorkspaceUiState({
      isOpen: true,
      activeTab: 'assets',
      sessionTabs: { s1: 'assets', s2: 'deck' },
    })
    expect(parsed.activeTab).toBe('materials')
    expect(parsed.sessionTabs).toEqual({ s1: 'materials', s2: 'deck' })
  })
})
