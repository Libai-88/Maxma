import { describe, expect, test } from 'bun:test'

import { createPluginRegistryStore, disabledPanesFromSnapshot } from '../src/lib/pluginRegistry'
import { availableWorkbenchTabs, resolveWorkbenchTab } from '../src/components/workbench/panes'
import type { CapabilityPluginItem, CapabilityPluginSnapshot } from '../src/types/plugins'

function item(id: string, enabled = true): CapabilityPluginItem {
  return {
    id, title: id, description: '', version: '1.0.0', apiVersion: 1, builtin: true, source: 'builtin',
    enabled, active: enabled, status: enabled ? 'loaded' : 'disabled', health: enabled ? 'healthy' : 'disabled', warnings: [],
    manifest: { id, version: '1.0.0', apiVersion: 1, title: id, description: '', scopes: ['web'], capabilities: [id], panes: [id] },
    registered: { capabilities: [], tools: [], deferredTools: [], panes: [id], objectTypes: [], docs: [], routes: [] },
  }
}

function snapshot(disabledPanes: string[], registryEnabled = true): CapabilityPluginSnapshot {
  return {
    ok: true, apiVersion: 1, registryEnabled,
    plugins: [item('deck', !disabledPanes.includes('deck')), item('canvas'), item('materials')],
    disabled: { registryEnabled, tools: [], panes: disabledPanes, capabilities: disabledPanes, objectTypes: [] },
    docs: [],
  }
}

describe('R16 前端插件注册表与工作台面板的联动', () => {
  test('availableWorkbenchTabs 过滤禁用 Pane，resolveWorkbenchTab 自动回退到可用面板', () => {
    const bridge = { desktop: true, browser: true }
    const all = availableWorkbenchTabs(bridge)
    expect(all).toContain('deck')
    const filtered = availableWorkbenchTabs(bridge, ['deck', 'materials'])
    expect(filtered).not.toContain('deck')
    expect(filtered).not.toContain('materials')
    expect(filtered).toContain('canvas')
    expect(filtered).toContain('reasoning')
    expect(resolveWorkbenchTab(filtered, 'deck')).toBe('reasoning')
    expect(resolveWorkbenchTab(['reasoning'], 'deck')).toBe('reasoning')
  })

  test('disabledPanesFromSnapshot 在注册表关闭时返回空集合（回退旧行为）', () => {
    expect(disabledPanesFromSnapshot(snapshot(['deck']))).toEqual(['deck'])
    expect(disabledPanesFromSnapshot(snapshot(['deck'], false))).toEqual([])
  })

  test('pluginRegistry store 加载、启停与错误回执，disabledPanes 引用稳定', async () => {
    let current = snapshot([])
    const toggled: Array<{ id: string; enabled: boolean }> = []
    let failToggle = false
    const store = createPluginRegistryStore({
      fetchSnapshot: async () => current,
      toggle: async (id, enabled) => {
        if (failToggle) throw new Error('依赖冲突：research 仍在使用 materials')
        toggled.push({ id, enabled })
        current = snapshot(enabled ? [] : [id])
      },
    })

    await store.load()
    expect(store.getState().loaded).toBe(true)
    expect(store.getState().disabledPanes).toEqual([])
    const ref1 = store.getState().disabledPanes
    await store.load(true)
    expect(store.getState().disabledPanes).toBe(ref1)

    expect(await store.toggle('deck', false)).toBe(true)
    expect(toggled).toEqual([{ id: 'deck', enabled: false }])
    expect(store.getState().disabledPanes).toEqual(['deck'])
    expect(store.getState().togglingId).toBeNull()

    failToggle = true
    expect(await store.toggle('materials', false)).toBe(false)
    expect(store.getState().error).toContain('依赖冲突')
    expect(store.getState().disabledPanes).toEqual(['deck'])
  })
})
