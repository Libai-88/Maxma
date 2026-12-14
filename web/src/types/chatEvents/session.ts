/**
 * types/chat/session.ts — 会话级通知、状态与记忆活动事件（R13 体量拆分，纯搬家）。
 *
 * 不属于单轮流式的内容：连接/诊断/队列/会话替换/记忆写入活动。
 */

import type { RateLimitDetails } from './usage'

export interface NoticeEvent {
  type: 'notice'
  payload: { level: 'info' | 'warning' | 'error'; message: string; source?: string }
}

/** 会话创建/替换后的引擎诊断与模型回退提示。 */
export interface SessionDiagnosticsEvent {
  type: 'session_diagnostics'
  payload: {
    diagnostics: Array<{ type: 'info' | 'warning' | 'error'; message: string }>
    model_fallback?: string | null
  }
}

export interface IrcMessageEvent {
  type: 'irc_message'
  payload: { from: string; to: string; body: string; id: string }
}

export interface ErrorEvent {
  type: 'error'
  payload: {
    code: string
    message: string
    category?: 'user_error' | 'tool_error' | 'system_error' | 'rate_limit' | 'cancelled'
    details?: RateLimitDetails & Record<string, unknown>
    trace_id?: string
    diagnostic?: Record<string, unknown>
  }
}

export interface PongEvent {
  type: 'pong'
  payload: Record<string, never>
}

/**
 * QUEUE-001：pi 的 steering / followUp 队列快照。
 *
 * 运行中继续发消息时，`steer` 在下一次 LLM 调用前插入、`followUp` 等本轮做完
 * 再投递，两者都排队。pi 每次给**完整快照**，前端据此显示"还有几条在排队"。
 */
export interface QueueUpdateEvent {
  type: 'queue_update'
  payload: {
    steering: string[]
    follow_up: string[]
  }
}

/**
 * M1：扩展命令通过 pi 官方 runtime 替换了当前会话（newSession / fork /
 * switchSession）。前端还订阅在旧 session id 上，收到后必须切到新会话。
 */
export interface SessionReplacedEvent {
  type: 'session_replaced'
  payload: {
    previous_session_id: string
    session_id: string
    reason: 'new' | 'fork' | 'resume'
    session_file?: string | null
  }
}

/**
 * MEMORY-EVENTS-001：`remember_memory` 的工具活动，由**后端**在 `done` 之后批量
 * 合成为一整套事件流（`chat-ws.ts` 的 `finishTurn`，顺序：memory_start →
 * memory_tool_* → memory_done）。
 *
 * ⚠️ 这组类型此前被标成 `UNIMPLEMENTED: 无发射端/无订阅`——那是 pi 迁移前的判断。
 * 事实相反：后端 `MEMORY_WRITE_TOOLS` 命中时收集活动并在回合结束时发射，
 * 前端 `useChat.ts` 的 `handleMemoryToolEvent` 也在消费（`done` 之后才到达，
 * 所以它在 `currentTurn` 守卫之前按 `turn_id` 自行查找目标轮次）。
 * 注释与代码相反，比没有注释更糟——接手者会据此以为这是死代码。
 */
export interface MemoryToolStartEvent {
  type: 'memory_tool_start'
  payload: {
    turn_id: string
    tool_name: string
    input: string
  }
}

/** 记忆工具执行完成（MEMORY-EVENTS-001，由后端在 done 后合成；同 MemoryToolStartEvent）。 */
export interface MemoryToolEndEvent {
  type: 'memory_tool_end'
  payload: {
    turn_id: string
    tool_name: string
    output: string
    elapsed: number
  }
}

/** 记忆工具执行失败（MEMORY-EVENTS-001；同 MemoryToolStartEvent）。 */
export interface MemoryToolErrorEvent {
  type: 'memory_tool_error'
  payload: {
    turn_id: string
    tool_name: string
    error: string
  }
}

/** 记忆活动流开始（MEMORY-EVENTS-001；同 MemoryToolStartEvent）。 */
export interface MemoryStartEvent {
  type: 'memory_start'
  payload: {
    turn_id: string
  }
}

/** 记忆活动流结束（MEMORY-EVENTS-001；同 MemoryToolStartEvent）。 */
export interface MemoryDoneEvent {
  type: 'memory_done'
  payload: {
    turn_id: string
  }
}
