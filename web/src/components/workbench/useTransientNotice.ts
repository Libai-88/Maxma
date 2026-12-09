/**
 * useTransientNotice — 临时提示条：显示一句话，过一会儿自动消失。
 *
 * 为什么单独成 hook：之前每个调用点都自己写 `setNotice(x)` + `setTimeout(() => setNotice(''), 1800)`。
 * 组件卸载后（例如关掉工作台面板）那些定时器仍然会触发，对已卸载的组件调 setState。
 * React 18 不再为此报警，所以这类泄漏一直没被发现。
 *
 * 这里只有**一个**定时器：新的提示进来时先清掉旧的，卸载时也清掉。
 * 连续触发（例如快速保存两次）不会留下两个竞争的清除任务。
 */
import { useCallback, useEffect, useRef, useState } from 'react'

export interface TransientNotice {
  notice: string
  /** 显示一句话；duration 毫秒后自动清空。传 0 表示常驻，直到被下一条替换。 */
  notify: (message: string, duration?: number) => void
  /** 立即清空。 */
  clear: () => void
}

export function useTransientNotice(defaultDuration = 1800): TransientNotice {
  const [notice, setNotice] = useState('')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  useEffect(() => clearTimer, [clearTimer])

  const notify = useCallback((message: string, duration = defaultDuration) => {
    clearTimer()
    setNotice(message)
    if (duration > 0) {
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        setNotice('')
      }, duration)
    }
  }, [clearTimer, defaultDuration])

  const clear = useCallback(() => {
    clearTimer()
    setNotice('')
  }, [clearTimer])

  return { notice, notify, clear }
}
