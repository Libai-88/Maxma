/**
 * types/capabilities.ts - 能力仪表盘、健康检查、MaxmaBlocker 拒止锚。
 *
 * 从 `types/index.ts` 抽出(体量棘轮)。**纯类型搬家**,无运行时变化。
 */

// === Capabilities 能力仪表盘 ===

/** 项目信任状态（GET/POST /api/project-trust）。 */
export interface ProjectTrustStatus {
  cwd: string
  trusted: boolean
  stored: boolean
  default_project_trust: 'ask' | 'always' | 'never'
  source: string
  store_path: string
}

export interface CapabilitiesResponse {
  /** 命令执行环境（2026-12）：bash 缺失时本会话已切到 powershell，UI 用它给安装提示。 */
  shell?: {
    forced?: 'none' | 'bash' | null
    bash?: { ok: boolean; path?: string; source?: string }
    fallbackActive?: boolean
  }
  settings: Record<string, unknown>
  tools: ToolItem[]
  tool_categories: Record<string, ToolItem[]>
  /** 当前环境的工具可用性；`tools` 保持全局注册表不变（CAP-TOOLS-AVAIL-001）。 */
  tool_availability?: Record<string, ToolAvailabilityEntry>
  mcp_servers: Record<string, unknown>[]
  discovered_mcp?: Record<string, unknown>[]
  providers: ProviderItem[]
  env: Record<string, string>
  system: Record<string, number | boolean>
  memory?: { total: number; categories: Record<string, number> }
  plugins?: Record<string, unknown>[]
  config_sources?: {
    /** `reader` = 该来源在代码里的实际读取点，用于自证「存在 ≠ 生效」。 */
    sources: Array<{ name: string; path: string; priority: number; exists: boolean; scope: string; description: string; reader?: string }>
    active_count: number
    total_count: number
    conflicts: Array<{ scope: string; sources: string[]; severity: string; note: string }>
    resolution_order: string[]
    /** 项目信任闸门状态（W0）：未信任时 .pi 扩展/设置/技能不加载。 */
    project_trust?: ProjectTrustStatus
  }
  // ── Phase 4 能力发现清单（动态计算） ──
  version?: string
  features?: CapabilityFeatures
  sidecar?: SidecarStatus
  endpoints?: string[]
}

export type CapabilityFeatureConfig = Record<string, unknown> & { enabled?: boolean; engine_supported?: boolean; user_toggleable?: boolean; reason?: string | null }

/** 能力发现清单的特性集合。键为特性名，值为该特性的运行时配置。 */
export interface CapabilityFeatures {
  mcp?: CapabilityFeatureConfig
  memory?: CapabilityFeatureConfig
  tts?: CapabilityFeatureConfig
  sub_agents?: CapabilityFeatureConfig
  collab?: CapabilityFeatureConfig
  plugins?: CapabilityFeatureConfig
  rules?: CapabilityFeatureConfig
  tools?: CapabilityFeatureConfig
  models?: CapabilityFeatureConfig
  [key: string]: CapabilityFeatureConfig | undefined
}

/** Sidecar 运行状态。 */
export interface SidecarStatus {
  status: 'running' | 'stopped' | string
  version?: string | null
}

export interface ToolItem {
  name: string
  label: string
  description: string
  category: string
  builtin: boolean
}

/**
 * 工具可用性（CAP-TOOLS-AVAIL-001）。
 *
 * `tools` 仍是全局注册表；这张表只补充“当前环境能不能直接用”：
 * available / fallback（会话会换 fallback 指定的工具）/ unavailable。
 */
export type ToolAvailabilityStatus = 'available' | 'fallback' | 'unavailable'

export interface ToolAvailabilityEntry {
  status: ToolAvailabilityStatus
  fallback?: string
  reason?: string
}

export interface ProviderItem {
  id: string
  name: string
  provider: string
  model: string
  enabled: boolean
}


// === 健康检查 ===

export interface ComponentHealth {
  status: 'ok' | 'degraded' | 'error'
  latency_ms: number | null
  detail: string | null
  reason_code?: string | null
  retry_at?: number | null
  updated_at?: number | null
  summary?: string | null
}

export interface HealthResponse {
  status: 'ok' | 'degraded'
  version: string
  llm: ComponentHealth
  memory: ComponentHealth
  native_tools: ComponentHealth
  mcp_tools: ComponentHealth
  providers?: Record<string, ComponentHealth>
  ltm?: ComponentHealth & { provider_id?: string | null }
  provider_diagnostics_enabled?: boolean
  timestamp: number
}


// === MaxmaBlocker 拒止锚 ===

export interface BlockerEntry {
  path: string
  description: string
}

export interface ListBlockerResponse {
  entries: BlockerEntry[]
}

