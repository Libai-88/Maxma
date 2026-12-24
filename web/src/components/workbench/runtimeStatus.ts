import type { SessionRuntimeSnapshot } from '@/types/runtime'

export type RuntimeStatusTone = 'success' | 'warning' | 'danger' | 'muted'

export interface RuntimeStatusInput {
  snapshot?: SessionRuntimeSnapshot
  recovering: boolean
  connected: boolean
  reconnectAttempts: number
  reconnectExhausted: boolean
  loadFailed?: boolean
  recoveryError?: string
}

export interface RuntimeStatusView {
  label: string
  tone: RuntimeStatusTone
  detail: string
}

/** 将会话 WS 与 Runtime 快照合成为工作台标题栏的一条轻量状态。 */
export function runtimeStatusView(input: RuntimeStatusInput): RuntimeStatusView {
  const snapshot = input.snapshot
  const seq = snapshot ? ` · 事件 ${snapshot.eventSeq}` : ''

  if (!input.connected) {
    if (input.reconnectExhausted) {
      return { label: '连接失败', tone: 'danger', detail: `自动重连已停止${seq}` }
    }
    if (input.reconnectAttempts > 0) {
      return { label: '重连中', tone: 'warning', detail: `第 ${input.reconnectAttempts} 次尝试${seq}` }
    }
    return { label: '连接中', tone: 'muted', detail: `等待会话连接${seq}` }
  }

  if (input.recovering) {
    return { label: '恢复中', tone: 'warning', detail: `正在回放 Runtime 事件${seq}` }
  }
  if (input.loadFailed || input.recoveryError) {
    return { label: '恢复失败', tone: 'danger', detail: input.recoveryError || 'Runtime 状态暂时不可用' }
  }
  if (!snapshot) {
    return { label: '准备中', tone: 'muted', detail: '正在读取 Runtime 状态' }
  }

  switch (snapshot.status) {
    case 'busy':
      return { label: '运行中', tone: 'success', detail: `Runtime 正在工作 · 事件 ${snapshot.eventSeq}` }
    case 'waiting_user':
      return { label: '等待确认', tone: 'warning', detail: `等待用户确认 · 事件 ${snapshot.eventSeq}` }
    case 'failed':
      return { label: '运行失败', tone: 'danger', detail: snapshot.lastError?.message ?? `Runtime 报错 · 事件 ${snapshot.eventSeq}` }
    case 'stopped':
      return { label: '已停止', tone: 'muted', detail: `Runtime 已停止 · 事件 ${snapshot.eventSeq}` }
    case 'starting':
      return { label: '启动中', tone: 'warning', detail: `Runtime 正在启动 · 事件 ${snapshot.eventSeq}` }
    case 'recovering':
      return { label: '恢复中', tone: 'warning', detail: `Runtime 正在恢复 · 事件 ${snapshot.eventSeq}` }
    case 'ready':
    default:
      return { label: '已就绪', tone: 'success', detail: `Runtime 已同步 · 事件 ${snapshot.eventSeq}` }
  }
}
