/**
 * types/chat/index.ts — 聊天域类型的统一出口（R13 体量拆分）。
 *
 * 事件定义分家后，`ServerEvent` 联合体留在这一层：`hooks/chat/eventRegistry.ts`
 * 用 `Record<ServerEvent['type'], true>` 在编译期逐一对账，union 必须能看见
 * 全部成员，所以它放在 barrel 里而不是某个子文件。
 */

export * from './stream'
export * from './usage'
export * from './session'
export * from './interaction'
export * from './ui'

// `export *` 不会把名字带进本文件作用域，联合体里的裸名仍需显式 import。
import type {
  AnswerEvent,
  BashExecutionUpdateEvent,
  CustomMessageEvent,
  DoneEvent,
  RetryEndEvent,
  RetryStartEvent,
  ThinkingDeltaEvent,
  ThinkingEndEvent,
  ThinkingStartEvent,
  TodoReminderEvent,
  TokenEvent,
  ToolEndEvent,
  ToolErrorEvent,
  ToolStartEvent,
  ToolUpdateEvent,
} from './stream'
import type {
  ContextCompressedEvent,
  ContextCompressingEvent,
  ContextUsageEvent,
  LlmUsageEvent,
} from './usage'
import type {
  ErrorEvent,
  IrcMessageEvent,
  MemoryDoneEvent,
  MemoryStartEvent,
  MemoryToolEndEvent,
  MemoryToolErrorEvent,
  MemoryToolStartEvent,
  NoticeEvent,
  PongEvent,
  QueueUpdateEvent,
  SessionDiagnosticsEvent,
  SessionReplacedEvent,
} from './session'
import type {
  ActionFailedEvent,
  ArtifactEvent,
  ArtifactResultEvent,
  AskUserEvent,
  CollaborationUpdateEvent,
  ExtensionUiRequestEvent,
  GoalUpdatedEvent,
  PermissionModeUpdatedEvent,
  PlanCompletedEvent,
  PlanProposedEvent,
  PlanStepEndEvent,
  PlanStepErrorEvent,
  PlanStepStartEvent,
  TaskBriefUpdateEvent,
  TaskReviewUpdateEvent,
} from './interaction'

// === 联合体：服务端 → 浏览器 WS 事件 ===

/**
 * ServerEvent 联合 —— 服务端→浏览器 WS 事件。
 *
 * 真实通路:
 *   - 基础对话: thinking_start/end, token, tool_start/end/error, answer, done, error
 *   - 推理: thinking_start/end
 *   - 工具进度: tool_update (tool_execution_update)
 *   - 审批: ask_user, pong
 *   - 上下文管理: context_compressed, context_compressing
 *   - 重试: retry_start, retry_end
 *   - 运行时通知: notice, todo_reminder, irc_message
 *   - 用量: context_usage (独立事件), done.payload.context_usage (内嵌)
 *
 * 实现状态（2026-11-02 复核）：
 *   - plan_* — 已实现：后端透传 sidecar 的 plan_proposed/step_start/step_end/step_error/completed
 *   - artifact / artifact_result — 已实现：后端 TOOL_END 检测写文件工具后合成 / 回执
 *   - memory_* — 已实现：`remember_memory` 的工具活动由后端在 done 后合成整套事件流
 *     （chat-ws.ts 的 finishTurn，MEMORY-EVENTS-001），前端 handleMemoryToolEvent 消费
 *   - workflow_step_start/end/error / workflow_completed — 2026-11-02 起**不存在**：
 *     后端那条死的 REST 工作流面（`bun-backend/src/routes/workflows.ts` 空 deps 挂载，
 *     sidecar 分支永远走不到）连同 kernel 的 `execute_workflow_step` 已整体删除，
 *     前端也从没有过消费者。恢复自动化是独立工作项，届时事件类型/分支/UI 一起新建。
 *   - llm_usage — 不属于前端：`chat-ws.ts` 的 `case "llm_usage"` 每条路径都 return，
 *     只落台账与 metrics，永不透传浏览器。用量到前端的常规路径是 done.payload.context_usage。
 *
 * 不变式（联合成员必须有分支）：新增 type 而不登记处理路径，
 *   1. `useChat.ts` 的 `SERVER_EVENT_HANDLER_TYPES`（Record<ServerEvent['type'], true>）
 *      缺键 → tsc 报错；
 *   2. `useChat.ts` 的 `SERVER_EVENT_HANDLER_TYPES`（`Record<ServerEvent['type'], true>`）在编译期
 *      逐一对账，并断言事件 switch 保留 `default` 兜底 → 测试红。
 */
export type ServerEvent =
  | ThinkingStartEvent
  | TokenEvent
  | ThinkingEndEvent
  | ThinkingDeltaEvent
  | ToolStartEvent
  | ToolEndEvent
  | ToolErrorEvent
  | ToolUpdateEvent
  | RetryStartEvent
  | RetryEndEvent
  | TodoReminderEvent
  | NoticeEvent
  | SessionDiagnosticsEvent
  | IrcMessageEvent
  | BashExecutionUpdateEvent
  | AnswerEvent
  | CustomMessageEvent
  | LlmUsageEvent
  | DoneEvent
  | ErrorEvent
  | PongEvent
  | ContextUsageEvent
  | ContextCompressedEvent
  | ContextCompressingEvent
  | ArtifactEvent
  | ArtifactResultEvent
  | AskUserEvent
  | ExtensionUiRequestEvent
  | QueueUpdateEvent
  | SessionReplacedEvent
  | PlanProposedEvent
  | PlanStepStartEvent
  | PlanStepEndEvent
  | PlanStepErrorEvent
  | PlanCompletedEvent
  | MemoryStartEvent
  | MemoryToolStartEvent
  | MemoryToolEndEvent
  | MemoryToolErrorEvent
  | MemoryDoneEvent
  | GoalUpdatedEvent
  | CollaborationUpdateEvent
  | TaskReviewUpdateEvent
  | TaskBriefUpdateEvent
  | PermissionModeUpdatedEvent
  | ActionFailedEvent
  | import('../model-fallback').ModelFallbackEvent
