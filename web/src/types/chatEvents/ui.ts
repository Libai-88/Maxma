/**
 * types/chat/ui.ts — 前端 UI 状态类型（R13 体量拆分，纯搬家）。
 *
 * 这些不是 WS 事件，而是前端自己维护的渲染态：轮次事件块、气泡引用、计划卡引用。
 */

import type { ParsedRef } from '@/utils/references'
import type { PlanCard } from './interaction'
import type { TurnUsage } from './usage'
import type { ToolReceipt } from '../objectReferences'

export interface ThinkingBlock {
  kind: 'thinking'
  tokens: string
  done: boolean
  becameAnswer: boolean
  consumed?: boolean  // 中间思考块（工具调用前的思考），UI 不渲染
  /** CHAT-UX-002：thinking_start 到达时间戳（ms），用于计算思考耗时 */
  startedAt?: number
  /** CHAT-UX-002：思考耗时（秒，1 位小数）；完成态 header 显示「思考 · N.Ns」 */
  elapsed?: number
}

/** ask_user 交互工具在前端存储的交互数据 */
export interface AskUserInteraction {
  question: string
  /** 交互模式：qa/single_choice/multi_choice/confirm 为普通询问；approval 为工具执行审批 */
  mode: 'qa' | 'single_choice' | 'multi_choice' | 'confirm' | 'approval'
  /** 普通模式为 string[]；approval 模式为 {label,value}[] */
  options: string[] | { label: string; value: string }[]
  interactionId: string
  submitted: boolean
  code?: string
  detail?: string
  /** approval 模式：风险等级 */
  risk_level?: 'low' | 'medium' | 'high'
  /** approval 模式：工具调用参数 */
  tool_input?: Record<string, unknown>
  /** 用户审批响应，持久化在交互数据中（而非组件 local ref）。
   *  防止 DynamicScroller 销毁重建后状态丢失。 */
  responded?: 'yes' | 'no' | null
}

export interface ToolCall {
  kind: 'tool'
  /** 引擎的 toolCallId（同一轮里同名工具多次调用时区分彼此的**唯一**依据）。 */
  callId?: string
  /**
   * NEST-001：父工具调用的 callId。
   * 有值时这是**子调用**（工具经 `ctx.executeTool()` 发起），渲染时缩进到父工具下。
   */
  parentCallId?: string
  name: string
  input: string
  output: string | null
  partialResult?: string
  elapsed: number | null
  status: 'running' | 'done' | 'error'
  toolData?: Record<string, unknown>
  receipt?: ToolReceipt
  /** 工具结果里的图片块（base64），用于工具卡缩略图。 */
  images?: Array<{ data: string; mimeType: string }>
  /** HISTORY-IMAGE-001：工具结果里的大图只回引用，由工具卡按需拉取。 */
  imageRefs?: ChatImageRef[]
  /** ask_user 交互工具的额外数据 */
  interaction?: AskUserInteraction
}

/** 后台记忆 consumer 的 CRUD 工具调用（渲染在轮次底部小字区） */
export interface MemoryToolEvent {
  kind: 'memory_tool'
  name: string
  input: string
  output: string | null
  elapsed: number | null
  status: 'running' | 'done' | 'error'
}

/** 系统通知事件（如上下文压缩通知，渲染在轮次事件流中） */
export interface SystemTurnEvent {
  kind: 'system'
  /** 子类型，如 context_compressed */
  detail?: string
  content: string
  /** 结构化载荷：需要渲染成卡片的通知（如 model_fallback）把字段放这里，
      content 仍保留纯文本，便于拷贝与旧会话回放。 */
  data?: Record<string, unknown>
  timestamp: number
}

export type TurnEvent = ThinkingBlock | ToolCall | MemoryToolEvent | SystemTurnEvent

/**
 * HISTORY-IMAGE-001：历史大图不在 get_messages 里内联 base64，
 * 只回绝对 message/block 下标，由气泡内的 <HistoryImage> 按需取回。
 */
export interface ChatImageRef {
  sessionId: string
  message: number
  block: number
  mimeType: string
  bytes?: number
}

export interface ChatTurn {
  id: string
  userMessage: string
  refs: ParsedRef[]
  events: TurnEvent[]
  memoryEvents?: MemoryToolEvent[]
  finalAnswer: string | null
  /** 后端生成的 turn_id，用于关联后台记忆 consumer 的事件 */
  turnId?: string
  /** 计划卡片（plan_proposed 事件） */
  planCard?: PlanCard
  /** 情绪匹配的贴纸 URL */
  stickerUrl?: string
  /**
   * 用户随这一轮发送的图片（data URL）。
   * 实时轮次来自 composer 的 blob 预览；历史轮次来自 pi user message 的 image block。
   * 只用于气泡展示，不参与再次发送。
   */
  images?: string[]
  /** 历史大图的按需引用（与 images 二选一，见 ChatImageRef）。 */
  imageRefs?: ChatImageRef[]
  /** pi 报告的每轮用量（模型 / token / 时长 / 缓存）；无 usage 的老轮次为空。 */
  usage?: TurnUsage
  /**
   * 这一轮是被用户/其它窗口停止的（done.payload.cancelled）。
   * 停止后保留已流出的半句，但界面上必须标出来——否则一个 3 个字的
   * 回复看起来就像模型只肯说 3 个字。
   */
  cancelled?: boolean
}
