/** 能力插件注册表前端类型（与后端 `/api/plugin-registry` 响应契约对齐，跨层不 import 后端源码）。 */

export interface CapabilityPluginManifest {
  id: string
  version: string
  apiVersion: number
  title: string
  description: string
  scopes: Array<'backend' | 'sidecar' | 'web' | 'desktop'>
  capabilities: string[]
  objectTypes?: string[]
  tools?: string[]
  panes?: string[]
  dependencies?: string[]
  permissions?: string[]
}

export type CapabilityPluginHealth = 'healthy' | 'degraded' | 'disabled' | 'failed' | 'incompatible'

export interface CapabilityPluginDoc {
  id: string
  capabilityId?: string
  title: string
  summary?: string
  skill?: string
  markdown?: string
}

export interface CapabilityPluginItem {
  id: string
  title: string
  description: string
  version: string
  apiVersion: number
  builtin: boolean
  source: 'builtin' | 'trusted'
  originDir?: string
  enabled: boolean
  active: boolean
  status: 'loaded' | 'disabled' | 'failed' | 'incompatible'
  health: CapabilityPluginHealth
  warnings: string[]
  error?: { code: string; message: string }
  manifest: CapabilityPluginManifest
  registered: {
    capabilities: string[]
    tools: string[]
    deferredTools: string[]
    panes: string[]
    objectTypes: string[]
    docs: CapabilityPluginDoc[]
    routes: Array<{ method: string; path: string; description?: string }>
  }
}

export interface DisabledContributionSets {
  registryEnabled: boolean
  tools: string[]
  panes: string[]
  capabilities: string[]
  objectTypes: string[]
}

export interface CapabilityPluginSnapshot {
  ok: boolean
  apiVersion: number
  registryEnabled: boolean
  plugins: CapabilityPluginItem[]
  disabled: DisabledContributionSets
  docs: CapabilityPluginDoc[]
}
