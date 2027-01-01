/**
 * connectionNotice — 「连接断了」这句话该怎么说。
 *
 * 事故形状（2026-12-10 真机复现）：停掉后端 26 秒，
 *  - 空会话下**一个提示都没有**——`ChatWindow` 里那条「连接已断开，正在重连…」
 *    只在 `hasMessages` 分支渲染，欢迎屏根本不挂它；
 *  - `reconnectAttempts` 一直停在 1，因为每次重连都先执行一次 90 秒的
 *    `waitForBackend()`，用户既看不到"第几次"，也等不到"已达上限"的手动重连按钮。
 *
 * 这里只负责文案；时长/次数由通道状态算好传进来，便于单测。
 */

export interface ConnectionNoticeInput {
  /** 是否已连上。连着就什么都不显示。 */
  connected: boolean
  /** 已重连次数（通道的 reconnectAttempts）。 */
  attempts: number
  /** 断开起始时间戳（ms）；null = 不知道，按 0 秒计。 */
  disconnectedAt: number | null
  /** 当前时间戳（ms），由调用方按秒 tick 传入。 */
  now: number
  /** 已放弃自动重连（attempts >= 上限）。 */
  exhausted: boolean
}

export interface ConnectionNotice {
  /** 是否要显示这条提示。 */
  visible: boolean
  /** 文案。 */
  text: string
  /** 是否给出「立即重连」入口。 */
  canRetry: boolean
}

/** 已等秒数：向上取整到秒，避免 0.4s 显示成 0 秒后又跳 1 秒。 */
export function connectionElapsedSeconds(disconnectedAt: number | null, now: number): number {
  // 用 == null 而不是 falsy：0 是合法时间戳（单测里就拿它当起点）。
  if (disconnectedAt == null) return 0
  return Math.max(0, Math.ceil((now - disconnectedAt) / 1000))
}

export function connectionNotice(input: ConnectionNoticeInput): ConnectionNotice {
  if (input.connected) return { visible: false, text: '', canRetry: false }
  const seconds = connectionElapsedSeconds(input.disconnectedAt, input.now)
  if (input.exhausted) {
    return {
      visible: true,
      text: seconds > 0
        ? `试了几次还是没连上（已等 ${seconds} 秒）。可以再试一次。`
        : '试了几次还是没连上，可以再试一次。',
      canRetry: true,
    }
  }
  const attempt = Math.max(0, Math.floor(input.attempts))
  const progress = attempt > 0 ? `第 ${attempt + 1} 次试着接上` : '正在试着接上'
  return {
    visible: true,
    text: seconds > 0 ? `刚才断开了，${progress}（已等 ${seconds} 秒）。` : `刚才断开了，${progress}。`,
    canRetry: true,
  }
}

/**
 * 重连时的健康检查预算。
 *
 * 首次连接允许长等（桌面壳可能先起窗口、后起后端，90 秒都算正常）；
 * 重连不能照搬——外层已经有指数退避，再套一次 90 秒，`reconnectAttempts`
 * 在 90 秒内不会前进，用户看不到"第几次"，也永远走不到"放弃"那一步。
 */
export function reconnectHealthBudget(attempts: number): { maxAttempts: number; intervalMs: number } {
  return attempts > 0 ? { maxAttempts: 4, intervalMs: 1000 } : { maxAttempts: 45, intervalMs: 2000 }
}
