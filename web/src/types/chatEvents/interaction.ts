/**
 * types/chat/interaction.ts — 交互、计划、产物、目标模式事件（R13 体量拆分，纯搬家）。
 *
 * 需要用户或前端回执的那一类：审批问答、扩展对话框、计划卡、产物动作、
 * 目标状态、协作/审查更新、权限广播。
 */

import type { InteractiveArtifact } from '../workbench'
import type { PermissionMode } from '../session'

/**
 * EXT-UI-001：pi 扩展的 `ctx.ui` 请求。
 *
 * 由 kernel 的 `extension-ui.ts` 把 `ExtensionUIContext` 回调转成 WS 帧。
 * `method` 为对话框类（select/confirm/input/editor）时需要前端回
 * `extension_ui_response`；`notify` 是 fire-and-forget，不需要回。
 *
 * 为什么不复用 ask_user：那条走审批门，超时**默认拒绝**；扩展对话框超时按
 * pi 官方默认值回填（select/input/editor → undefined，confirm → false）。
 * 合并会让两类超时语义互相污染。
 */
export interface ExtensionUiRequestEvent {
  type: 'extension_ui_request'
  payload: {
    id: string
    method:
      | 'select'
      | 'confirm'
      | 'input'
      | 'editor'
      | 'notify'
      | 'setStatus'
      | 'setWidget'
      | 'setTitle'
      | 'set_editor_text'
    title?: string
    /** select 的候选项。 */
    options?: string[]
    /** confirm 的正文说明。 */
    message?: string
    /** input 的占位符 / editor 的预填内容。 */
    placeholder?: string
    /** input 是否密码框（Maxma 扩展：模型 OAuth 的 secret 输入）。 */
    secret?: boolean
    prefill?: string
    /** notify 的级别。 */
    notify_type?: 'info' | 'warning' | 'error'
    /** 对话框超时（毫秒）；到期前端可自行收起。 */
    timeout?: number
    /** setStatus：状态键与文本（undefined 表示清空）。 */
    statusKey?: string
    statusText?: string
    /** setWidget：挂件键、文本行与位置。 */
    widgetKey?: string
    widgetLines?: string[]
    widgetPlacement?: 'aboveEditor' | 'belowEditor'
    /** set_editor_text：预填输入框的文本。 */
    text?: string
  }
}

export interface AskUserEvent {
  type: 'ask_user'
  payload: {
    tool_name: string
    /** 审批对应的那一次工具调用的 id（与 tool_start 的 tool_call_id 同源）。 */
    tool_call_id?: string
    question: string
    /** 交互模式：qa/single_choice/multi_choice/confirm 为普通询问；approval 为工具执行审批 */
    mode: 'qa' | 'single_choice' | 'multi_choice' | 'confirm' | 'approval'
    /** 普通模式为 string[]；approval 模式为 {label,value}[] */
    options: string[] | { label: string; value: string }[]
    interaction_id: string
    code?: string
    /** approval 模式：审批原因/说明 */
    detail?: string
    /** approval 模式：风险等级。
     * 已实现（Phase 2.1）：session-bridge.ts parseApprovalTitle 从格式化 title 解析。 */
    risk_level?: 'low' | 'medium' | 'high'
    /** approval 模式：工具调用参数。
     * 已实现（Phase 2.1）：session-bridge.ts parseApprovalTitle 从格式化 title 解析。 */
    tool_input?: Record<string, unknown>
  }
}

/** 已接通：由后端 chat.py 透传 sidecar 的 plan_proposed 事件。 */
export interface PlanProposedEvent {
  type: 'plan_proposed'
  payload: {
    plan_id: string
    steps: string[]
    plan_text: string
  }
}

/** 已接通：同 PlanProposedEvent，由后端透传。 */
export interface PlanStepStartEvent {
  type: 'plan_step_start'
  payload: {
    step_index: number
    step_description: string
    tool_hint?: string
    total_steps: number
  }
}

/** 已接通：同 PlanProposedEvent，由后端透传。 */
export interface PlanStepEndEvent {
  type: 'plan_step_end'
  payload: {
    step_index: number
    step_description: string
    status: 'done' | 'skipped'
  }
}

/** 已接通：同 PlanProposedEvent，由后端透传。 */
export interface PlanStepErrorEvent {
  type: 'plan_step_error'
  payload: {
    step_index: number
    step_description: string
    error: string
    replanning: boolean
    skipped?: boolean
  }
}

/** 已接通：同 PlanProposedEvent，由后端透传。 */
export interface PlanCompletedEvent {
  type: 'plan_completed'
  payload: {
    summary: {
      total_steps: number
      current_step_index: number
      statuses: Record<string, string>
      failure_count: number
      replan_count: number
      is_complete: boolean
    }
  }
}

/** 前端计划卡片状态 */
export interface PlanCard {
  planId: string
  steps: string[]
  planText: string
  status: 'pending' | 'approved' | 'modified' | 'rejected' | 'running' | 'failed' | 'replanning'
  /** 当前执行步骤索引（-1 表示未开始） */
  currentStepIndex?: number
  /** 各步骤状态：{ step_index_str: 'pending' | 'running' | 'done' | 'failed' | 'skipped' } */
  stepStatuses?: Record<string, string>
  /** 工具提示 */
  toolHints?: Record<string, string>
  /** 失败次数 */
  failureCount?: number
  /** 重规划次数 */
  replanCount?: number
}

/** 已实现：后端 TOOL_END 检测文件写入工具后合成（Phase 2.2）。
 * 事件负载为 InteractiveArtifact（choice 类型），token 中编码文件路径。 */
export interface ArtifactEvent {
  type: 'artifact'
  payload: InteractiveArtifact
}

/** ARTIFACT-ACK-001：后端对 artifact_action 的确认回执。
 * status=completed 表示动作成功；status=error 表示执行失败（token 失效/
 * 动作非法等），前端据此回滚乐观的"已提交"标记。 */
export interface ArtifactResultEvent {
  type: 'artifact_result'
  payload: {
    artifact_id: string
    action_id: string
    status: 'completed' | 'error'
    content?: string | null
    error?: string | null
  }
}

// === GAP-B1-001：目标模式状态事件 ===

export interface TaskBriefUpdateEvent {
  type: 'task_brief_update'
  payload: {
    turn_id?: string
    status: 'thinking' | 'clarify' | 'ready' | 'fallback'
    summary?: string
    questions?: string[]
    missing?: string[]
    assumptions?: string[]
    confidence?: number
    riskLevel?: 'low' | 'medium' | 'high'
    executionPrompt?: string
    error?: string
  }
}

export interface CollaborationUpdateEvent {
  type: 'collaboration_update'
  payload: {
    status: 'queued' | 'error'
    mode: 'steer' | 'follow_up'
    message: string
  }
}

export interface TaskReviewUpdateEvent {
  type: 'task_review_update'
  payload: {
    status: 'available' | 'accepted' | 'revising'
    turn_id: string
    answer?: string
    message?: string
  }
}

export interface TaskReviewState {
  turnId: string
  status: 'available' | 'revising'
  answer: string
}

export interface GoalUpdatedEvent {
  type: 'goal_updated'
  payload: {
    goal: {
      id: string
      objective: string
      status: 'active' | 'paused' | 'budget-limited' | 'complete' | 'dropped'
      tokensUsed?: number
      tokenBudget?: number
    } | null
    state?: { enabled?: boolean; mode?: string } | null
  }
}

/**
 * PERM-ANNOUNCE-001：内核每次改 `record.permissionMode` 都广播这一条。
 *
 * 这个字段有两个写入方（`set_permission_mode` 四档、WS「自动执行」开关走的
 * `set_auto_approve` 两态），以前谁都不通知谁：拨完开关，权限选择器还按自己 GET
 * 到的旧值渲染，显示的是内核并不在的档位。现在两个消费者都从这一条事件收敛，
 * 同一会话的另一个标签页也跟着走。
 */
export interface PermissionModeUpdatedEvent {
  type: 'permission_mode_updated'
  payload: {
    permission_mode: PermissionMode
  }
}

/**
 * ACTION-FAIL-001：会话级动作（ask_user 应答 / 自动执行开关 / 计划操作 /
 * 计划模式 / 检查点）的 RPC 失败回执。此前这五条路径的失败被
 * `.catch(() => {})` 吞掉，乐观 UI 停在错误值上、重试毫无反应。
 * 成功路径各有各的回执（permission_mode_updated / goal_updated /
 * artifact_result），失败路径统一走这一条 → 全局 toast。
 */
export interface ActionFailedEvent {
  type: 'action_failed'
  payload: {
    /** 动作的人类可读名（后端已本地化，如「自动执行开关」） */
    action: string
    message: string
  }
}
