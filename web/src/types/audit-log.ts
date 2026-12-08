/**
 * Audit Log（审计日志）类型定义
 *
 * 本文件是 AuditLog 类型的源头（real definitions），types/index.ts 通过
 * `export * from './audit-log'` 聚合再导出，保证 `import { X } from '@/types'` 向后兼容。
 */

// === 审计日志 AuditLog ===

export interface AuditLogRecord {
  timestamp: string
  epoch: number
  type: string
  target: string
  detail: string
  data_size: number
  status: string
  extra?: Record<string, unknown>
}

export interface AuditLogStats {
  total: number
  by_type: Record<string, number>
  by_status: Record<string, number>
  top_targets: Array<{ target: string; count: number }>
}

export interface AuditLogListResponse {
  records: AuditLogRecord[]
}
