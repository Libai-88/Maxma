/**
 * types/chat/stream.ts — 对话流式与工具事件（R13 体量拆分，纯搬家）。
 *
 * 一轮对话里"模型正在说什么、工具在干什么、重试到第几次"的事件都在这里。
 */

import type { ContextUsage } from '../misc'
import type { PiUsage } from './usage'

export interface ThinkingStartEvent {
  type: 'thinking_start'
  payload: { timestamp: number }
}

export interface TokenEvent {
  type: 'token'
  payload: { token: string }
}

export interface ThinkingEndEvent {
  type: 'thinking_end'
  payload: { timestamp: number }
}

export interface ThinkingDeltaEvent {
  type: 'thinking_delta'
  payload: { delta: string }
}

export interface ToolStartEvent {
  type: 'tool_start'
  payload: {
    tool_name: string
    input: string
    tool_call_id?: string
    /** NEST-001：工具通过 ctx.executeTool() 发起的子调用会带父调用 id。 */
    parent_tool_call_id?: string
  }
}

export interface ToolEndEvent {
  type: 'tool_end'
  payload: {
    tool_name: string
    output: string
    elapsed: number
    tool_data?: Record<string, unknown>
    run_id?: string
    tool_call_id?: string
    parent_tool_call_id?: string
  }
}

export interface ToolErrorEvent {
  type: 'tool_error'
  payload: { tool_name: string; error: string; elapsed?: number; tool_call_id?: string; parent_tool_call_id?: string }
}

export interface ToolUpdateEvent {
  type: 'tool_update'
  payload: { tool_name: string; partial_result: string; tool_call_id?: string }
}

export interface RetryStartEvent {
  type: 'retry_start'
  payload: { attempt: number; max_attempts: number; delay_ms: number; error_message: string }
}

export interface RetryEndEvent {
  type: 'retry_end'
  payload: { success: boolean; attempt: number; final_error?: string }
}

export interface TodoReminderEvent {
  type: 'todo_reminder'
  payload: { todos: Array<{ content: string; status: string }>; attempt: number; max_attempts: number }
}

/**
 * 用户 shell 的实时输出块（T1）。
 *
 * sidecar 在命令执行期间逐块发 `bash_execution_update`，不是模型 token；
 * 前端把它追加到 `detail: "shell_running"` 的系统事件里，命令结束再由
 * `runShellCommand` 落成最终退出码/截断信息。
 */
export interface BashExecutionUpdateEvent {
  type: 'bash_execution_update'
  payload: { id: string; delta: string }
}

export interface AnswerEvent {
  type: 'answer'
  payload: {
    content: string
    /**
     * 引擎（pi）在 message_end 上带出的权威用量。bridge 一直发，
     * 但此前类型只声明 content，前端把整包丢了；这里补上供
     * llm_usage 缺失时兜底（老引擎/缓存预热轮）。
     */
    usage?: PiUsage | null
    provider?: string | null
    model?: string | null
    request_duration_ms?: number | null
    request_shape_hash?: string | null
    prefix_fingerprint?: string | null
    fingerprint_epoch?: number | null
  }
}

export interface DoneEvent {
  type: 'done'
  payload: { turn_id?: string; context_usage?: ContextUsage }
}

/**
 * pi 扩展 `sendMessage({ display: true })` 的自定义消息。
 * 它不是 assistant 回答，前端只作为轮次内系统卡片渲染。
 */
export interface CustomMessageEvent {
  type: 'custom_message'
  payload: {
    custom_type: string
    content: string
  }
}
