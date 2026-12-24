/**
 * 前端能力插件注册表状态（R16）。
 *
 * 纯 store + useSyncExternalStore 绑定：WorkbenchHost 订阅 disabledPanes 过滤
 * 侧边栏入口，诊断抽屉订阅插件列表与启停操作。后端返回完整最新快照，禁用面板
 * 的集合引用在内容未变时保持复用，避免多余重渲染。
 */

import { useSyncExternalStore } from 'react'
import type { CapabilityPluginItem, CapabilityPluginSnapshot } from '@/types/plugins'

export interface PluginRegistryState {
  loaded: boolean
  loading: boolean
  registryEnabled: boolean
  plugins: CapabilityPluginItem[]
  disabledPanes: string[]
  disabledTools: string[]
  disabledObjectTypes: string[]
  togglingId: string | null
  error: string | null
}

export interface PluginRegistryClient {
  fetchSnapshot(): Promise<CapabilityPluginSnapshot>
  toggle(id: string, enabled: boolean): Promise<unknown>
}

const initialState: PluginRegistryState = {
  loaded: false,
  loading: false,
  registryEnabled: true,
  plugins: [],
  disabledPanes: [],
  disabledTools: [],
  disabledObjectTypes: [],
  togglingId: null,
  error: null,
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index])
}

/** 从后端快照提取工作台应隐藏的 Pane id（纯函数）。 */
export function disabledPanesFromSnapshot(snapshot: CapabilityPluginSnapshot): string[] {
  return snapshot.disabled?.registryEnabled === false ? [] : [...(snapshot.disabled?.panes ?? [])]
}

const defaultClient: PluginRegistryClient = {
  async fetchSnapshot() {
    const { api } = await import('@/api')
    return api.listCapabilityPlugins()
  },
  async toggle(id: string, enabled: boolean) {
    const { api } = await import('@/api')
    return api.toggleCapabilityPlugin(id, enabled)
  },
}

export function createPluginRegistryStore(client: PluginRegistryClient = defaultClient) {
  let state: PluginRegistryState = initialState
  const listeners = new Set<() => void>()
  let loadPromise: Promise<void> | null = null

  const emit = () => {
    for (const listener of listeners) listener()
  }

  const applySnapshot = (snapshot: CapabilityPluginSnapshot, extra?: Partial<PluginRegistryState>) => {
    const nextDisabledPanes = disabledPanesFromSnapshot(snapshot)
    const nextDisabledTools = snapshot.disabled?.tools ?? []
    const nextDisabledObjects = snapshot.disabled?.objectTypes ?? []
    state = {
      ...state,
      loaded: true,
      loading: false,
      registryEnabled: snapshot.registryEnabled !== false,
      plugins: snapshot.plugins ?? [],
      disabledPanes: sameStrings(state.disabledPanes, nextDisabledPanes) ? state.disabledPanes : nextDisabledPanes,
      disabledTools: sameStrings(state.disabledTools, nextDisabledTools) ? state.disabledTools : [...nextDisabledTools],
      disabledObjectTypes: sameStrings(state.disabledObjectTypes, nextDisabledObjects) ? state.disabledObjectTypes : [...nextDisabledObjects],
      error: null,
      ...extra,
    }
    emit()
  }

  async function load(force = false): Promise<void> {
    if (loadPromise && !force) return loadPromise
    loadPromise = (async () => {
      state = { ...state, loading: true }
      emit()
      try {
        applySnapshot(await client.fetchSnapshot())
      } catch (error) {
        state = { ...state, loading: false, error: error instanceof Error ? error.message : String(error) }
        emit()
      } finally {
        loadPromise = null
      }
    })()
    return loadPromise
  }

  async function toggle(id: string, enabled: boolean): Promise<boolean> {
    state = { ...state, togglingId: id, error: null }
    emit()
    try {
      await client.toggle(id, enabled)
      await load(true)
      state = { ...state, togglingId: null }
      emit()
      return true
    } catch (error) {
      state = { ...state, togglingId: null, error: error instanceof Error ? error.message : String(error) }
      emit()
      return false
    }
  }

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    load,
    toggle,
    applySnapshot,
    reset() {
      state = initialState
      loadPromise = null
      emit()
    },
  }
}

export const pluginRegistryStore = createPluginRegistryStore()

export function usePluginRegistryState(): PluginRegistryState {
  return useSyncExternalStore(pluginRegistryStore.subscribe, pluginRegistryStore.getState, pluginRegistryStore.getState)
}
