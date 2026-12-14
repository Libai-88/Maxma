/**
 * types/client-messages.ts - WebSocket 客户端 → 服务端消息。
 *
 * 从 `types/index.ts` 抽出(体量棘轮)。**纯类型搬家**,无运行时变化。
 */

import type { CanvasAgentResultMessage } from './workbench'

// === WebSocket 客户端 → 服务端消息 ===

export interface ChatMessage {
  type: 'chat'
  payload: {
    message: string
    /**
     * 图片附件（/api/upload 返回的 `local:<path>` 列表）。
     * 后端只转发路径，sidecar 读盘并转成 pi 原生 PromptOptions.images。
     */
    images?: string[]
    turn_id?: string
    task_brief?: boolean
    /** IDEMPOTENCY-001：客户端消息幂等 id（发送失败重试复用，后端据此去重） */
    client_msg_id?: string
    /** 前端 privateMode 用：控制 localStorage 持久化，后端不需要（B2）。 */
    private?: boolean
    /** 会话级语义；per-turn 发但实际由建会时 permission_mode 决定（B2/B1）。 */
    auto_approve?: boolean
    provider_id?: string
    model_name?: string
    /** 调节 UI（ModelSettingsPanel）从未挂载，始终默认值（B2）。 */
    temperature?: number
    /** 同 temperature，孤儿 UI，始终默认值（B2）。 */
    max_tokens?: number
    /** THINKING-WIRE-001：思考开关——后端读取并传给 sidecar create_session
     *  thinking_level（OMP thinkingLevel），已真实生效。
     *  THINKING-LEVELS-001：多级字符串（off/minimal/low/medium/high/xhigh/max），
     *  兼容旧 bool（true → high / false → off）。 */
    thinking?: boolean | string
  }
}

export interface CancelMessage {
  type: 'cancel'
  payload: Record<string, never>
}

/** 心跳（`useChat.ts` 的 ping 定时器）。后端 `ping` 分支不读 payload，
 *  实际发出的帧没有 payload 字段，故声明为可选。 */
export interface PingMessage {
  type: 'ping'
  payload?: Record<string, never>
}

/** 用户对 ask_user 交互工具的响应 */
export interface UserResponseMessage {
  type: 'user_response'
  payload: {
    interaction_id: string
    response: string | string[]
  }
}

/**
 * EXT-UI-001：回扩展对话框的应答。
 * 与 UserResponseMessage 分开——那条走审批门（超时默认拒绝），这条走扩展 UI 桥
 * （超时按 pi 官方默认值回填）。混用会让两类超时语义互相污染。
 */
export interface ExtensionUiResponseMessage {
  type: 'extension_ui_response'
  payload: {
    id: string
    value?: string
    confirmed?: boolean
    cancelled?: boolean
  }
}

/** 会话中途更新 auto_approve 设置 */
export interface UpdateAutoApproveMessage {
  type: 'update_auto_approve'
  payload: {
    auto_approve: boolean
  }
}

export interface ArtifactActionMessage {
  type: 'artifact_action'
  payload: {
    artifact_id: string
    action_id: string
    token: string
  }
}

/** 计划卡片的用户回执（approve/modify/reject）→ 后端 plan_action RPC。 */
export interface PlanResponseMessage {
  type: 'plan_response'
  payload: {
    plan_id: string
    action: 'approve' | 'modify' | 'reject'
    modified_plan?: string
  }
}

/** 会话计划模式开关 → 后端 set_plan_mode RPC。 */
export interface SetPlanModeMessage {
  type: 'set_plan_mode'
  payload: { enabled: boolean }
}

/** 检查点保存/回退 → 后端 checkpoint_action RPC。 */
export interface CheckpointActionMessage {
  type: 'checkpoint_action'
  payload: {
    action: 'save' | 'restore'
    goal?: string
  }
}

/** 目标模式操作 → 后端 goal_action RPC（回执为 goal_updated 事件）。 */
export interface GoalActionMessage {
  type: 'goal_action'
  payload: {
    action: 'set' | 'replace' | 'pause' | 'resume' | 'drop'
    objective?: string
    token_budget?: number
  }
}

/** 流式进行中立即调整（后端 steer RPC）。 */
export interface SteerMessage {
  type: 'steer'
  payload: { message: string }
}

/** 流式进行中排入下一步的补充要求（后端 follow_up RPC）。 */
export interface FollowUpMessage {
  type: 'follow_up'
  payload: { message: string }
}

/** 回合验收：接受或带反馈重做（后端复用 chat 路径发起修订轮）。 */
export interface TaskReviewMessage {
  type: 'task_review'
  payload: {
    action: 'accept' | 'revise'
    feedback?: string
  }
}

/** 需求澄清：回答澄清问题。 */
export interface TaskBriefAnswerMessage {
  type: 'task_brief_answer'
  payload: { answer: string }
}

/** 需求澄清：按澄清后的执行提示或原始请求开跑。 */
export interface TaskBriefExecuteMessage {
  type: 'task_brief_execute'
  payload: {
    execution_prompt?: string
    use_original?: boolean
  }
}

/** 需求澄清：放弃澄清（后端补发 done{cancelled}）。 */
export interface TaskBriefCancelMessage {
  type: 'task_brief_cancel'
  payload?: Record<string, never>
}

/** 需求澄清面板的三个动作（`useChat.ts` 内部 helper 的参数类型）。 */
export type TaskBriefMessage =
  | TaskBriefAnswerMessage
  | TaskBriefExecuteMessage
  | TaskBriefCancelMessage

/**
 * ClientMessage 联合 —— 浏览器→服务端 WS 消息。
 *
 * 权威白名单是 `bun-backend/src/routes/chat-ws.ts` 的 `CLIENT_MESSAGE_TYPES`
 * （17 项）：白名单外的 type 被后端**静默丢弃**。本联合与白名单的双向对账由
 * `ClientMessage` 联合锁定（前端多发 → 后端吞掉；前端漏声明 →
 * 发送点失去类型检查）。此前联合只覆盖 6 项，另外 10 项以无类型对象字面量发出，
 * 字段拼错不会有任何提示。
 */
export type ClientMessage =
  | ChatMessage
  | CancelMessage
  | PingMessage
  | UserResponseMessage
  | ExtensionUiResponseMessage
  | UpdateAutoApproveMessage
  | ArtifactActionMessage
  | PlanResponseMessage
  | SetPlanModeMessage
  | CheckpointActionMessage
  | GoalActionMessage
  | SteerMessage
  | FollowUpMessage
  | TaskReviewMessage
  | TaskBriefAnswerMessage
  | TaskBriefExecuteMessage
  | TaskBriefCancelMessage
  | CanvasAgentResultMessage

