import { create } from 'zustand'
import { api } from '@/api'
import { toErrorMessage } from '@/utils/error'
import type {
  Plugin,
  PluginDetail,
  InstallPluginRequest,
  InstallPluginResponse,
} from '@/types/plugin'

export interface PluginState {
  plugins: Plugin[]
  loading: boolean
  error: string
  installing: boolean
  installProgress: { spec: string; status: string } | null
  restartRequired: boolean
  loadPlugins: () => Promise<void>
  installPlugin: (request: InstallPluginRequest) => Promise<InstallPluginResponse>
  uninstallPlugin: (name: string) => Promise<void>
  togglePlugin: (name: string, enabled: boolean) => Promise<{ enabled: boolean; restartRequired: boolean }>
  markRestartRequired: () => void
  getPluginDetail: (name: string) => Promise<PluginDetail>
  clearError: () => void
}

export const usePluginStore = create<PluginState>()((set, get) => {
  function patch(p: Partial<PluginState>) {
    set(p)
  }

  async function loadPlugins() {
    patch({ loading: true, error: '' })
    try {
      const data = await api.listPlugins()
      patch({ plugins: data })
    } catch (e) {
      patch({ error: toErrorMessage(e) })
      throw e
    } finally {
      patch({ loading: false })
    }
  }

  async function installPlugin(request: InstallPluginRequest): Promise<InstallPluginResponse> {
    patch({
      installing: true,
      installProgress: { spec: request.spec, status: 'installing' },
      error: '',
    })
    try {
      const result = await api.installPlugin(request)
      if (result.ok && result.plugin) {
        patch({
          plugins: [...get().plugins, result.plugin],
          ...(result.restart_required ? { restartRequired: true } : {}),
        })
      } else if (result.ok) {
        // 安装成功但响应中没有 plugin 对象，重新加载列表
        await loadPlugins()
        if (result.restart_required) patch({ restartRequired: true })
      }
      patch({ installProgress: { spec: request.spec, status: 'success' } })
      return result
    } catch (e) {
      patch({ error: toErrorMessage(e), installProgress: { spec: request.spec, status: 'error' } })
      throw e
    } finally {
      patch({ installing: false })
      setTimeout(() => patch({ installProgress: null }), 3000)
    }
  }

  async function uninstallPlugin(name: string) {
    try {
      await api.uninstallPlugin(name)
      patch({ plugins: get().plugins.filter(p => p.name !== name) })
    } catch (e) {
      patch({ error: toErrorMessage(e) })
      throw e
    }
  }

  async function togglePlugin(name: string, enabled: boolean) {
    try {
      const result = await api.togglePlugin(name, enabled)
      const nextEnabled = typeof result.enabled === 'boolean' ? result.enabled : enabled
      const restartRequired = Boolean(result.restart_required)
      patch({
        plugins: get().plugins.map(p => p.name === name ? { ...p, enabled: nextEnabled } : p),
        ...(restartRequired ? { restartRequired: true } : {}),
      })
      return { enabled: nextEnabled, restartRequired }
    } catch (e) {
      patch({ error: toErrorMessage(e) })
      throw e
    }
  }

  function markRestartRequired() {
    patch({ restartRequired: true })
  }

  async function getPluginDetail(name: string): Promise<PluginDetail> {
    try {
      return await api.getPluginDetail(name)
    } catch (e) {
      patch({ error: toErrorMessage(e) })
      throw e
    }
  }

  function clearError() {
    patch({ error: '' })
  }

  return {
    // state
    plugins: [],
    loading: false,
    error: '',
    installing: false,
    installProgress: null,
    restartRequired: false,
    // actions
    loadPlugins,
    installPlugin,
    uninstallPlugin,
    togglePlugin,
    markRestartRequired,
    getPluginDetail,
    clearError,
  }
})
