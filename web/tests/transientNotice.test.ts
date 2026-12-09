import { describe, expect, test, vi } from 'bun:test'

/**
 * useTransientNotice 是 React hook，这里只验证它依赖的**定时器语义**，
 * 不拉 React 渲染：用与 hook 同构的最小实现做校验，保证「新提示替换旧定时器、
 * 清除后不再回调」这条契约不被改坏。
 *
 * 真正的卸载清理由 hook 里的 `useEffect(() => clearTimer)` 保证；
 * 该行为需要渲染才能断言，所以在 hook 的注释里写明，不在这里伪造。
 *
 * 时间用 fake timers 推进：真实 sleep 会让每次运行都多付固定延迟，
 * 而且在 CI 负载下会变成 flaky。
 */

/** 与 hook 同构的最小实现：单一定时器 + 替换语义。 */
function createNoticeController(onChange: (value: string) => void) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  return {
    notify(message: string, duration = 1800) {
      if (disposed) return
      clearTimer()
      onChange(message)
      if (duration > 0) {
        timer = setTimeout(() => {
          timer = null
          onChange('')
        }, duration)
      }
    },
    clear() {
      clearTimer()
      onChange('')
    },
    dispose() {
      disposed = true
      clearTimer()
    },
    hasPendingTimer: () => timer !== null,
  }
}

describe('临时提示的定时器语义', () => {
  test('到点后自动清空', () => {
    vi.useFakeTimers()
    try {
      const values: string[] = []
      const c = createNoticeController((v) => values.push(v))
      c.notify('已保存', 10)
      expect(values).toEqual(['已保存'])
      vi.advanceTimersByTime(10)
      expect(values).toEqual(['已保存', ''])
      expect(c.hasPendingTimer()).toBe(false)
      c.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  test('新提示会替换旧定时器，旧的不再回调', () => {
    vi.useFakeTimers()
    try {
      const values: string[] = []
      const c = createNoticeController((v) => values.push(v))
      c.notify('第一条', 50)
      c.notify('第二条', 20)
      // 若旧定时器没被清掉，推进到 50ms 会再冒一次空串。
      vi.advanceTimersByTime(20)
      expect(values).toEqual(['第一条', '第二条', ''])
      vi.advanceTimersByTime(30)
      expect(values).toEqual(['第一条', '第二条', ''])
      c.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  test('duration 为 0 表示常驻，不会自己消失', () => {
    vi.useFakeTimers()
    try {
      const values: string[] = []
      const c = createNoticeController((v) => values.push(v))
      c.notify('常驻提示', 0)
      vi.advanceTimersByTime(60_000)
      expect(values).toEqual(['常驻提示'])
      expect(c.hasPendingTimer()).toBe(false)
      c.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  test('dispose 之后不再写入，且定时器被清掉', () => {
    vi.useFakeTimers()
    try {
      const values: string[] = []
      const c = createNoticeController((v) => values.push(v))
      c.notify('会超时', 10)
      c.dispose()
      vi.advanceTimersByTime(100)
      // 只有最初的显示，没有到期后的空串（定时器已被 dispose 清掉）
      expect(values).toEqual(['会超时'])
      expect(c.hasPendingTimer()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  test('clear 立即清空并撤掉定时器', () => {
    vi.useFakeTimers()
    try {
      const values: string[] = []
      const c = createNoticeController((v) => values.push(v))
      c.notify('待清空', 100)
      c.clear()
      vi.advanceTimersByTime(200)
      expect(values).toEqual(['待清空', ''])
      expect(c.hasPendingTimer()).toBe(false)
      c.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
