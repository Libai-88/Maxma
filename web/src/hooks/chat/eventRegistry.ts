/**
 * hooks/chat/eventRegistry.ts — 入站 WS 事件的编译期登记表。
 *
 * 从 `hooks/useChat.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家：
 * 这里是「哪些事件前端接得住」的唯一登记处，`useChat.ts` 继续 re-export，
 * 所以 `permission-mode-contract.test.ts` 对 `useChat.ts` 的源码断言仍然成立。
 *
 * ## 为什么这张表必须存在
 *
 * 类型是 `Record<ServerEvent['type'], true>`——只要有人往 `ServerEvent` 联合里
 * 加一个成员而不在这里登记，tsc 就报 "missing property"。
 *
 * 背景：此前联合里有四个 workflow_* 成员、事件 switch 没有 `default` 分支，
 * 后端广播它们时前端静默丢弃——类型面宣称接得住，页面照开，UI 永远少一块。
 */

import type { ServerEvent } from '@/types'

import { createLogger } from '@/utils/logger'

const log = createLogger('chat')

const _warnedUnknownEventTypes = new Set<string>()

/**
 * WS-EVENT-SINK-001：让未知入站事件**自我宣告**。
 *
 * 只写日志：不弹 toast、不改任何通道状态，per-channel 状态机不受影响。
 * 同一类型只警告一次——流式场景下同一未知类型可能每秒到达数十条，
 * 逐条打印会淹没 devtools。
 */
export function warnUnknownInboundEvent(sid: string, inboundType: string, inboundPayload: unknown): void {
  if (_warnedUnknownEventTypes.has(inboundType)) return
  _warnedUnknownEventTypes.add(inboundType)
  log.warn(
    `未处理的入站事件类型 "${inboundType}"（session=${sid}）：已丢弃。` +
    `若这是后端真实事件，需在 web/src/types/index.ts 的 ServerEvent 联合、` +
    `hooks/chat/eventRegistry.ts 的 SERVER_EVENT_HANDLER_TYPES 与事件 switch 补登记；` +
    `若这是上游改名，见 docs/contracts/ws-events.md。`,
    inboundPayload,
  )
}

/**
 * WS-EVENT-SINK-001：**入站事件必须被处理**的编译期锁。
 *
 * 登记了却没有真实分支的话，`permission-mode-contract.test.ts` 会在本表与
 * 事件 switch 之间暴露缺口（登记即分支）。
 */
export const SERVER_EVENT_HANDLER_TYPES: Record<ServerEvent['type'], true> = {
  // 基础对话（引擎产出，events.ts 映射）
  thinking_start: true,
  thinking_delta: true,
  thinking_end: true,
  token: true,
  tool_start: true,
  tool_update: true,
  tool_end: true,
  tool_error: true,
  answer: true,
  custom_message: true,
  done: true,
  error: true,
  // 重试 / 运行时通知
  retry_start: true,
  retry_end: true,
  todo_reminder: true,
  notice: true,
  session_diagnostics: true,
  irc_message: true,
  // T1：用户 shell 执行期间的逐块输出（不经过模型）
  bash_execution_update: true,
  // 审批与心跳
  ask_user: true,
  // QUEUE-001：pi 的 steering/followUp 队列快照
  queue_update: true,
  // M1：扩展命令替换了运行时会话，前端需切到新 session id
  session_replaced: true,
  // EXT-UI-001：pi 扩展的 ctx.ui 请求（select/confirm/input/editor/notify）
  extension_ui_request: true,
  pong: true,
  // 上下文管理与用量
  // llm_usage 是 pi 的权威用量（model_request / cache_warm）；此前它既不在联合
  // 也不在登记表，入口守卫 warn 一句就丢，对话里永远看不到每轮 token/模型。
  llm_usage: true,
  context_usage: true,
  context_compressing: true,
  context_compressed: true,
  // 计划模式
  plan_proposed: true,
  plan_step_start: true,
  plan_step_end: true,
  plan_step_error: true,
  plan_completed: true,
  // 子任务
  // 卡片（后端合成 / 回执）
  artifact: true,
  artifact_result: true,
  // 后台记忆 consumer
  memory_start: true,
  memory_tool_start: true,
  memory_tool_end: true,
  memory_tool_error: true,
  memory_done: true,
  // 目标模式与协作
  goal_updated: true,
  permission_mode_updated: true,
  collaboration_update: true,
  // 会话级动作失败回执（ACTION-FAIL-001）
  action_failed: true,
  task_review_update: true,
  task_brief_update: true,
  // MOD-1：本地模型失败自动回退的系统提示
  model_fallback: true,
}

/**
 * 已登记入站类型的查询集合。由 `SERVER_EVENT_HANDLER_TYPES` 的键**派生**，
 * 不是第二份手写清单——登记了处理器就自动 known，两边不可能漂移。
 */
export const knownInboundEventTypes = new Set<string>(Object.keys(SERVER_EVENT_HANDLER_TYPES))
