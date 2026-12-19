/**
 * sessionTabSignal — 并行会话标签上「这个会话现在什么状态」。
 *
 * 事故形状（2026-12-10 真机复现）：让后台会话在流式中途断开 WS，
 * 它那一格只多了个未读数（"19"），**没有任何"断线/没答完"的标记**；
 * 用户在别的会话里干活，会以为后台那次回答还在跑，其实早就断了。
 *
 * 纯函数，便于单测；标签组件只按结果渲染。
 */

import type { DotTone } from '@/components/ui/status-dot'

export interface SessionTabStatusInput {
  isStreaming: boolean
  isAwaitingUser: boolean
  disconnectedAt: number | null
  failedTurnIndex: number | null
  /** 另一个窗口正在这个会话里生成。 */
  foreignTurnActive?: boolean
}

export interface SessionTabSignal {
  /** 圆点语义色；null = 不画点。 */
  dotTone: DotTone | null
  /** 圆点的无障碍名（也当 title 的一部分）；null = 没有点。 */
  dotLabel: string | null
  /** 标签上可读的三字状态；null = 空闲，不占位。 */
  statusLabel: string | null
  /** 追加在会话标题后面的说明；null = 不加。 */
  titleSuffix: string | null
}

/** 断线优先于其它状态：正在输出但连接已断，说"后台输出中"是假话。 */
export function sessionTabSignal(status: SessionTabStatusInput | undefined): SessionTabSignal {
  if (!status) return { dotTone: null, dotLabel: null, statusLabel: null, titleSuffix: null }

  const disconnected = status.disconnectedAt != null
  if (disconnected) {
    return {
      dotTone: 'error',
      dotLabel: '连接已断开',
      statusLabel: '已断开',
      titleSuffix: ' — 连接已断开，切过去可手动重连',
    }
  }
  if (status.isStreaming || status.foreignTurnActive) {
    return { dotTone: 'primary', dotLabel: '后台输出中', statusLabel: '生成中', titleSuffix: ' — 正在生成回复' }
  }
  if (status.isAwaitingUser) {
    return { dotTone: 'warning', dotLabel: '等待审批', statusLabel: '待确认', titleSuffix: ' — 正在等待你确认' }
  }
  if (status.failedTurnIndex != null) {
    return {
      dotTone: 'warning',
      dotLabel: '有未完成的回复',
      statusLabel: '待重试',
      titleSuffix: ' — 上一条回复未完成，切过去可重试',
    }
  }
  return { dotTone: null, dotLabel: null, statusLabel: null, titleSuffix: null }
}
