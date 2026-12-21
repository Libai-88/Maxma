/**
 * Provider（模型供应商）类型定义
 *
 * 本文件是 Provider 类型的源头（real definitions），types/index.ts 通过
 * `export * from './provider'` 聚合再导出，保证 `import { X } from '@/types'` 向后兼容。
 */

// === 提供商管理 ===

export interface ProviderConfig {
  id: string
  provider_type: string
  label: string
  api_key: string
  /** 后端仅返回凭据是否存在，不返回明文或加密信封。 */
  api_key_configured?: boolean
  /**
   * 凭据健康状态：
   * - ok：可正常解密/使用
   * - missing：未填写
   * - decrypt_failed：有密文但当前 credential.key 解不开（换机/迁移/密钥丢失）
   */
  api_key_status?: 'ok' | 'missing' | 'decrypt_failed'
  base_url: string
  models: string[]
  enabled: boolean
  /** Maxma-managed provider that is ready without user credentials. */
  builtin?: boolean
  /**
   * 数值字段可为 null：PUT 是部分更新，省略表示保留原值，null 表示清除回服务端默认。
   * 编辑对话框清空输入框时传 null，才能真正把参数删掉。
   */
  context_window?: number | null
  max_tokens?: number | null
  temperature?: number | null
  top_p?: number | null
  extra_headers?: Record<string, string>
  timeout?: number | null
  /**
   * THINK-CAP-002：该渠道的模型是否支持思考档位。
   * 不开时 pi 对该模型只报「off」一档，输入框底部的思考选择器就只有「关闭」。
   */
  reasoning?: boolean
  /** 该渠道模型是否接受图片输入；开启后 Composer 的图片附件会作为原生 ImageContent 发送。 */
  supports_vision?: boolean
  /** 该渠道内支持图片输入的模型 id 白名单；非空时覆盖 supports_vision。 */
  vision_models?: string[]
  // 阶段 3.3：优先级（数字越小优先级越高，0 = 最高），用于 fallback 排序
  priority?: number
  // 阶段 3.3：运行时健康状态（由后台 health_monitor 维护，未持久化）
  health_status?: 'ok' | 'degraded' | 'error' | 'unknown'
  health_detail?: string | null
  health_latency_ms?: number | null
  health_reason_code?: string | null
  health_retry_at?: number | null
  health_updated_at?: number | null
  health_summary?: string | null
  last_check_time?: number
  consecutive_failures?: number
  /** 上次探测成功的时间戳（秒）。落库保存，刷新后仍在。 */
  last_ok_at?: number | null
}

export interface ListProvidersResponse {
  providers: ProviderConfig[]
}

export interface TestConnectionResponse {
  status: 'ok' | 'error'
  latency_ms: number | null
  detail: string | null
  reason_code?: string | null
  retry_at?: number | null
  updated_at?: number | null
  summary?: string | null
}

// 阶段 3.3：按需健康检查响应（POST /providers/{id}/health）
export interface ProviderHealthCheckResponse {
  status: 'ok' | 'degraded' | 'error'
  latency_ms: number | null
  detail: string | null
  reason_code?: string | null
  retry_at?: number | null
  updated_at?: number | null
  summary?: string | null
  last_check_time: number
  consecutive_failures: number
}

export interface DiscoverModelsResponse {
  models: string[]
}
