import { useCallback, useRef, type RefObject } from 'react'
import { revealClipPath, revealDurationMs, revealFrameAt, type RevealKind } from '../lib/liquid-reveal'

export interface RevealMetrics {
  seq: number
  kind: RevealKind
  reduced: boolean
  durationMs: number
  actualDurationMs: number
  /** 缩放峰值；>1 表示有一次过冲（新契约只允许一次，且 ≤5%） */
  overshootRatio: number
  frameCount: number
  frameMedianMs: number
  frameP95Ms: number
  cancelled: boolean
  /** 新契约恒为 0：位移绝不参与形态切换 */
  translateMaxPx: number
}

interface PlayOptions {
  seq: number
  kind: RevealKind
  reduced?: boolean
  onDone?: () => void
  onMetrics?: (m: RevealMetrics) => void
}

interface ActiveRun {
  seq: number
  rafId: number
  cancelled: boolean
}

const IDLE_STYLE = {
  opacity: '1',
  transform: 'none',
  clipPath: 'none',
  willChange: 'auto',
} as const

/**
 * 液体灌注：形态切换时由内容层自己"灌进"已经到位的窗口。
 * 只写 opacity / transform / clip-path 三个合成属性，不抓屏、无 WebGL、无逐帧 SVG。
 */
export function useLiquidReveal(targetRef: RefObject<HTMLElement | null>) {
  const activeRef = useRef<ActiveRun | null>(null)

  const applyIdle = useCallback(() => {
    const el = targetRef.current
    if (!el) return
    el.style.opacity = IDLE_STYLE.opacity
    el.style.transform = IDLE_STYLE.transform
    el.style.clipPath = IDLE_STYLE.clipPath
    el.style.willChange = IDLE_STYLE.willChange
  }, [targetRef])

  const cancel = useCallback(() => {
    const cur = activeRef.current
    if (!cur) return
    cur.cancelled = true
    cancelAnimationFrame(cur.rafId)
    activeRef.current = null
    applyIdle()
  }, [applyIdle])

  const play = useCallback((opts: PlayOptions) => {
    const el = targetRef.current
    if (!el) return
    cancel()

    const reduced = Boolean(opts.reduced)
    const durationMs = revealDurationMs(opts.kind, reduced)
    const run: ActiveRun = { seq: opts.seq, rafId: 0, cancelled: false }
    activeRef.current = run

    el.style.willChange = 'opacity, transform, clip-path'

    const intervals: number[] = []
    let start = 0
    let lastT: number | null = null
    let scalePeak = 0
    let frames = 0

    const finish = (actualMs: number) => {
      activeRef.current = null
      applyIdle()
      const sorted = [...intervals].sort((a, b) => a - b)
      opts.onMetrics?.({
        seq: opts.seq,
        kind: opts.kind,
        reduced,
        durationMs,
        actualDurationMs: Math.round(actualMs),
        overshootRatio: Number(scalePeak.toFixed(4)),
        frameCount: frames,
        frameMedianMs: sorted.length ? Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(2)) : 0,
        frameP95Ms: sorted.length ? Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!.toFixed(2)) : 0,
        cancelled: false,
        translateMaxPx: 0,
      })
      opts.onDone?.()
    }

    const tick = (nowMs: number) => {
      if (run.cancelled || activeRef.current !== run) return
      if (!start) start = nowMs
      const t = nowMs - start
      if (lastT !== null && t > lastT) intervals.push(t - lastT)
      lastT = t
      frames++

      const frame = revealFrameAt(t, opts.kind, reduced)
      el.style.opacity = frame.opacity.toFixed(3)
      el.style.transform = frame.scale === 1 ? 'none' : `scale(${frame.scale.toFixed(4)})`
      el.style.clipPath = revealClipPath(frame)
      scalePeak = Math.max(scalePeak, frame.scale)

      if (frame.done) {
        finish(t)
        return
      }
      run.rafId = requestAnimationFrame(tick)
    }

    // 先把起始帧写进去，避免第一帧 rAF 之前闪一下静止态
    const first = revealFrameAt(0, opts.kind, reduced)
    el.style.opacity = first.opacity.toFixed(3)
    el.style.transform = `scale(${first.scale.toFixed(4)})`
    el.style.clipPath = revealClipPath(first)

    // 让出一帧再起跑：形态切换会同时把 compact/full 子树 display 互换，
    // 那次布局若和动画首帧挤在同一帧里，首帧会长到 60ms（实测 P95=60.7ms）。
    // 两次 rAF 保证动画从"布局已稳定"的帧开始，代价是 1–2 帧（≈32ms）空窗，肉眼不可见。
    run.rafId = requestAnimationFrame(() => {
      if (run.cancelled || activeRef.current !== run) return
      run.rafId = requestAnimationFrame(tick)
    })
  }, [applyIdle, cancel, targetRef])

  return { play, cancel }
}
