/**
 * api/plugins.ts — 插件 CRUD / 配置 / 模型，以及会话分享与会话快照。
 *
 * 从 api/index.ts 拆出来（体量棘轮）。插件管理面（Jet Hub RPC）不在本文件，
 * 见 `api/jet-hub.ts`。
 */

import type { CreateShareRequest, SessionShare, SessionSnapshot } from '@/types/collab'
import type { InstallPluginRequest, InstallPluginResponse, Plugin, PluginDetail } from '@/types/plugin'
import type { CapabilityPluginSnapshot } from '@/types/plugins'

import { sessPath } from './sessions'

type Request = <T>(url: string, options?: RequestInit) => Promise<T>

export function createPluginsApi(request: Request) {
  return {
    listPlugins: () =>
      request<Plugin[]>('/plugins'),

    getPluginDetail: (name: string) =>
      request<PluginDetail>(`/plugins/${encodeURIComponent(name)}`),

    installPlugin: (body: InstallPluginRequest) =>
          request<InstallPluginResponse>('/plugins/install', { method: 'POST', body: JSON.stringify(body) }),

    uninstallPlugin: (name: string) =>
          request<{ ok: boolean }>(`/plugins/${encodeURIComponent(name)}`, { method: 'DELETE' }),

    togglePlugin: (name: string, enabled: boolean) =>
      request<{ ok: boolean; enabled?: boolean; restart_required?: boolean }>(`/plugins/${encodeURIComponent(name)}/toggle`, {
        method: 'PUT',
        body: JSON.stringify({ enabled }),
      }),

    // ── 能力插件注册表（R16，独立于上面的 DSH 模型插件） ──

    listCapabilityPlugins: () =>
      request<CapabilityPluginSnapshot>('/plugin-registry'),

    getCapabilityPluginHealth: () =>
      request<{ ok: boolean; registryEnabled: boolean; plugins: Array<{ id: string; status: string }> }>('/plugin-registry/health'),

    toggleCapabilityPlugin: (id: string, enabled: boolean) =>
      request<{ ok: boolean; enabled: boolean; active: boolean; restart_required?: boolean; restartRequired?: boolean }>(
        `/plugin-registry/${encodeURIComponent(id)}/toggle`,
        { method: 'PUT', body: JSON.stringify({ enabled }) },
      ),

    reloadCapabilityPlugins: () =>
      request<CapabilityPluginSnapshot>('/plugin-registry/reload', { method: 'POST' }),

    updatePluginConfig: (name: string, config: Record<string, unknown>) =>
      request<{ ok: boolean; restart_required?: boolean }>(`/plugins/${encodeURIComponent(name)}/config`, {
        method: 'PUT',
        body: JSON.stringify({ config }),
      }),

    getPluginConfig: (name: string) =>
      request<{ config: Record<string, unknown> }>(`/plugins/${encodeURIComponent(name)}/config`),

    /**
     * 插件提供的渠道及其模型清单（模型选择器的数据源）。
     *
     * ⚠️ 插件渠道不在 `providers.yaml` 里 —— 凭据与端点在插件自己的适配器内。
     * 不单独取这一步，插件模型在 pi 侧能解析、在模型选择器里却选不到。
     */
    listPluginModels: (name: string) =>
      request<{ providers: Array<{ id: string; name: string; models: Array<{ id: string; name?: string; supportsVision?: boolean }> }> }>(
        `/plugins/${encodeURIComponent(name)}/models`,
      ),

    // ── Collaboration 协作 ──

    listSessionShares: (sessionId: string) =>
      request<SessionShare[]>(`${sessPath(sessionId)}/shares`),

    createSessionShare: (body: CreateShareRequest) =>
      request<SessionShare>(`${sessPath(body.session_id)}/shares`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),

    revokeSessionShare: (shareId: string) =>
          request<{ ok: boolean }>(`/shares/${encodeURIComponent(shareId)}`, { method: 'DELETE' }),

    listSessionSnapshots: (sessionId: string) =>
      request<SessionSnapshot[]>(`${sessPath(sessionId)}/snapshots`),

    createSessionSnapshot: (sessionId: string, title: string) =>
      request<SessionSnapshot>(`${sessPath(sessionId)}/snapshots`, {
        method: 'POST',
        body: JSON.stringify({ title }),
      }),

    deleteSessionSnapshot: (snapshotId: string) =>
          request<{ ok: boolean }>(`/snapshots/${encodeURIComponent(snapshotId)}`, { method: 'DELETE' }),

    // ── Rules 质量规则管理 ──
  }
}
