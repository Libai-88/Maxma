/**
 * types/index.ts - 前端类型的聚合入口。
 *
 * 本体已按域拆分,这里只做 re-export,保证既有 `import { X } from '@/types'` 全部不变。
 * 新增类型请放进对应域文件,不要再往本文件里加定义。
 *
 * 域文件:
 * - chat-events.ts      WebSocket 服务端事件 + ServerEvent 联合体 + 前端 UI 状态
 * - client-messages.ts  WebSocket 客户端 → 服务端消息
 * - capabilities.ts     能力仪表盘 / 健康检查 / MaxmaBlocker
 * - misc.ts             上下文窗口用量 / 内置工具清单
 * - 其余见下方 provider / session / mcp / news / metrics / activity / audit-log / plugin / collab
 */

export * from './chat-events'
export * from './client-messages'
export * from './capabilities'
export * from './misc'
export * from './objectReferences'

// === 已按域拆分的类型（保持向后兼容） ===
// 以下类型的定义已迁移到独立的域文件，此处通过 re-export 保证
// 现有 `import { X } from '@/types'` 用法不破坏。
export * from './provider'
export * from './session'
export * from './mcp'
export * from './news'
export * from './metrics'
export * from './activity'
export * from './audit-log'
export * from './plugin'
export * from './collab'
