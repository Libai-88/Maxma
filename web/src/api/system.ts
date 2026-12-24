/**
 * api/system.ts — 运行状态、设置、审计、指标、日志、活动与能力清单。
 *
 * 从 api/index.ts 拆出来（体量棘轮）。
 *
 * 两处**绕过 `request()`** 直接 fetch：`restart`（后端即将重启，不能走统一
 * 超时与 401 重试）与 `getErrorLogText`（返回纯文本而非 JSON）。两者都需要
 * 原始 `BASE` 与 Token，因此由 `index.ts` 注入，而不是在这里再算一遍。
 */

import type { ActivityClearResponse, ActivityRecentResponse, ActivityStatsResponse, AuditLogListResponse, AuditLogStats, BlockerEntry, CapabilitiesResponse, HealthResponse, ListBlockerResponse, ListNewsResponse, LlmUsageResponse, MetricsHistoryResponse, MetricsSnapshot, ProjectTrustStatus } from '@/types'
import type { UiPreferences } from '@/lib/frontend'
import type { RealtimePerfResponse } from './realtimePerfTypes'

type Request = <T>(url: string, options?: RequestInit) => Promise<T>

export interface SystemApiDeps {
  request: Request
  getToken: () => string
  ensureTokenLoaded: () => Promise<void>
  /** 同源 API 根（`/api`），由 index.ts 算一次后注入。 */
  baseUrl: string
}

export function createSystemApi({ request, getToken, ensureTokenLoaded, baseUrl: BASE }: SystemApiDeps) {
  const pickPath = async (type: 'file' | 'folder'): Promise<{ path: string | null }> => {
    const bridge = typeof window !== 'undefined' ? window.maxmaDesktop : undefined
    if (bridge?.pickPath) {
      const picked = await bridge.pickPath(type)
      return { path: picked.canceled ? null : picked.path ?? null }
    }
    try {
      return await request<{ path: string | null }>(`/select-file?type=${type}`)
    } catch (error) {
      const status = error && typeof error === 'object' && 'status' in error
        ? (error as { status?: unknown }).status
        : undefined
      if (status === 501) {
        throw new Error(
          type === 'folder'
            ? '当前为浏览器模式，请在输入框下方的工作区选择器中手动输入文件夹路径，或使用桌面端。'
            : '当前为浏览器模式，请使用上传入口，或使用桌面端选择文件。',
        )
      }
      throw error
    }
  }

  return {
    health: () =>
      request<HealthResponse>('/health'),

    getUiPreferences: async () => {
      const response = await request<{ preferences: UiPreferences }>('/ui-preferences')
      return response.preferences
    },

    setUiPreferences: async (patch: Partial<UiPreferences>) => {
      const response = await request<{ ok: boolean; preferences: UiPreferences }>('/ui-preferences', {
        method: 'PUT',
        body: JSON.stringify(patch),
      })
      return response.preferences
    },

    restart: async () => {
      // ensureTokenLoaded 内部已做「已加载则直接返回」，无需再判标志位。
      await ensureTokenLoaded()
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      const token = getToken()
      if (token) headers['X-Maxma-Token'] = token
      try {
        await fetch(`${BASE}/restart`, { method: 'POST', headers })
      } catch { /* server will close connection, expected */ }
    },

    // ── News ──

    listNews: () =>
      request<ListNewsResponse>('/news'),

    // 后端 GET /tools 返回裸数组 ToolInfo[]（非 {tools:[]} 包裹）。
    listTools: () =>
      request<import('@/types').ToolInfo[]>('/tools'),

    // ── OMP Settings ──

    getSettings: (paths?: string[]) => {
      const qs = paths ? `?paths=${encodeURIComponent(paths.join(','))}` : ''
      return request<Record<string, unknown>>(`/settings${qs}`)
    },

    setSetting: (path: string, value: unknown) =>
          request<{ ok: boolean }>('/settings', { method: 'PUT', body: JSON.stringify({ path, value }) }),



    // ── Persona 人设 ──

    selectFile: (type: 'file' | 'folder') => pickPath(type),

    selectFolder: () => pickPath('folder'),

    // ── 路径安全检查 ──

    checkPathBlocked: (path: string) =>
      request<{ blocked: boolean; reason: string | null; blocker_path: string | null }>(
        `/check-path-blocked?path=${encodeURIComponent(path)}`
      ),

    // ── MaxmaBlocker 拒止锚 ──

    listBlockers: () =>
      request<ListBlockerResponse>('/maxma-blocker'),

    addBlocker: (entry: { path: string; description: string }) =>
          request<BlockerEntry>('/maxma-blocker', { method: 'POST', body: JSON.stringify(entry) }),

    deleteBlocker: (index: number) =>
      request<{ status: string }>(`/maxma-blocker/${index}`, { method: 'DELETE' }),

    // ── MCP 服务器管理 ──

    // Audit Log
    getAuditLog: (params: string = '?limit=50') =>
      request<AuditLogListResponse>(`/audit-log${params}`),

    getAuditStats: () =>
      request<{ stats: AuditLogStats }>('/audit-log/stats'),

    clearAuditLog: () =>
      request<{ status: string; deleted: number }>('/audit-log/clear', { method: 'POST' }),

    encryptApiKeys: () =>
          request<{ status: string; encrypted: number }>('/providers/encrypt-keys', { method: 'POST' }),

    // ── 运行时指标 Metrics ──

    getMetrics: () =>
      request<MetricsSnapshot>('/metrics'),

    getMetricsHistory: (windowSeconds: number = 3600) =>
      request<MetricsHistoryResponse>(`/metrics/history?window=${windowSeconds}`),

    /**
     * 逐次模型请求账本（pi 的 llm_usage_calls 表）。
     *
     * 后端 `/api/metrics/llm-usage` 一直在跑（summary + recent_calls），但此前
     * 没有任何前端消费者——聚合数字能在指标页看到，单次请求的模型/耗时/缓存
     * 状态却只能靠猜。这里接上，供「最近请求」表使用。
     */
    getLlmUsage: (params?: { windowSeconds?: number; provider?: string; model?: string }) => {
      const qs = new URLSearchParams()
      if (params?.windowSeconds) qs.set('window', String(params.windowSeconds))
      if (params?.provider) qs.set('provider', params.provider)
      if (params?.model) qs.set('model', params.model)
      const q = qs.toString()
      return request<LlmUsageResponse>(`/metrics/llm-usage${q ? `?${q}` : ''}`)
    },

    // ── 诊断与错误日志导出 ──

    /** 导出完整错误报告（JSON 格式，含系统信息 + 内存收集 + 日志扫描） */
    getErrorLog: () =>
      request<{
        generated_at: string
        system_info: Record<string, unknown>
        errors: Array<{
          timestamp: string
          level: string
          category: string
          message: string
          trace_id?: string
          session_id?: string
          request_id?: string
          logger_name?: string
          exception?: string
          extra?: Record<string, unknown>
          source_file?: string
          source_line?: number
        }>
        stats: {
          memory_error_count: number
          log_file_error_count: number
          merged_total: number
          uptime_seconds: number
          buffer_capacity: number
        }
      }>('/diagnostics/error-log'),

    /** 导出纯文本错误报告（便于下载或复制粘贴反馈给开发者） */
    getErrorLogText: async (): Promise<string> => {
      await ensureTokenLoaded()
      const headers: Record<string, string> = {}
      const token = getToken()
      if (token) {
        headers['X-Maxma-Token'] = token
      }
      const res = await fetch(`${BASE}/diagnostics/error-log/text`, { headers })
      if (!res.ok) {
        throw new Error(`导出错误日志失败: ${res.status}`)
      }
      return await res.text()
    },

    /** 获取日志文件列表及大小 */
    getLogFiles: () =>
      request<{ status: string; logs_dir: string; files: Array<{ name: string; size_bytes: number; size_mb: number; path: string }>; count: number; total_bytes: number; total_mb: number }>('/diagnostics/logs'),

    /** 实时语音与模型链路最近性能记录（来自 realtime-perf.jsonl，最多 50 条） */
    getRealtimePerf: () =>
      request<RealtimePerfResponse>('/diagnostics/realtime-perf'),

    /** 清理旧日志轮转文件（保留当前日志） */
    clearOldLogs: () =>
      request<{ status: string; deleted_count: number; freed_bytes: number; freed_mb: number; deleted_files: string[] }>('/diagnostics/logs', {
        method: 'DELETE',
      }),

    /** 回收旧上传文件（默认 30 天；历史图片按需从会话读取，不依赖 uploads）。 */
    clearUploads: (days = 30) =>
      request<{ deleted_count: number; freed_mb: number; days: number }>(`/uploads/gc?days=${days}`, {
        method: 'POST',
      }),

    // ── Activity 活动中心 ──

    /** 获取最近的活动记录 */
    getActivityRecent: (limit = 100) =>
      request<ActivityRecentResponse>(`/activity/recent?limit=${limit}`),

    /**
     * 历史活动（从数据库读）。
     * 内存缓冲只有 1000 条且重启即失，更早的记录走这里；before 是游标。
     */
    getActivityHistory: (params: { limit?: number; before?: number; category?: string; sessionId?: string; level?: string } = {}) => {
      const query = new URLSearchParams()
      if (params.limit !== undefined) query.set('limit', String(params.limit))
      if (params.before !== undefined) query.set('before', String(params.before))
      if (params.category) query.set('category', params.category)
      if (params.sessionId) query.set('session_id', params.sessionId)
      if (params.level) query.set('level', params.level)
      const suffix = query.toString()
      return request<{ records: ActivityRecentResponse['records']; hasMore: boolean }>(
        `/activity/history${suffix ? `?${suffix}` : ''}`,
      )
    },

    /** 获取活动统计信息 */
    getActivityStats: () =>
      request<ActivityStatsResponse>('/activity/stats'),

    /** 清空所有活动记录 */
    clearActivity: () =>
      request<ActivityClearResponse>('/activity', { method: 'DELETE' }),

    // ── Capabilities 能力仪表盘 ──

    /** 获取能力仪表盘数据 */
    getCapabilities: () =>
      request<CapabilitiesResponse>('/capabilities'),

    /** 读取某个项目目录的信任状态（W0b）。 */
    getProjectTrust: (cwd?: string) =>
      request<ProjectTrustStatus>(`/project-trust${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`),

    /** 信任/取消信任一个项目目录；只改信任存储，已有会话需 reload 或新建。 */
    setProjectTrust: (cwd: string, trusted: boolean) =>
      request<ProjectTrustStatus & { changed: boolean }>('/project-trust', {
        method: 'POST',
        body: JSON.stringify({ cwd, trusted }),
      }),

    // ── Plugin 管理 ──
  }
}
