/**
 * press-spring.ts — 全局指针按压物理回弹（一次事件委托，覆盖所有匹配元素）。
 *
 * 为什么用 WAAPI 驱动 CSS 独立属性 `scale` 而不是 CSS :active 过渡：
 * 1) transition 终点固定为 1 时，无论用什么缓动函数都无法越过终点产生真实回弹；
 * 2) 只动 CSS 独立属性 `scale`、不碰 `transform`，与布局位移动画、hover 位移完全正交；
 * 3) 类 `is-press-springing` 在回弹期间暂停 CSS 的 scale 过渡，保证 WAAPI 独占该属性。
 *
 * 本轮升级（v2 速度连续交接）：
 * - 每段动画由解析阻尼弹簧采样驱动；在快速连按、按下未到底就松手、回弹途中再按等打断点，
 *   从上一段解析轨迹的精确时钟位置 s(t) 和瞬时速度 s'(t) 计算当前 scale 与真实速度，
 *   把当前速度原封不动地传给下一段弹簧（与 iOS CASpringAnimation initialVelocity 同理），
 *   不再每次都以 0 初速度重新起跳。
 * - 动画全程跑在 WAAPI 合成器轨道上，不挂逐帧 JS 定时器。
 */
import { springProgressAt, sampleSpringProgress } from './motion-springs'

const PRESS_SELECTOR = '.press-scale, .kanna-icon-btn, .kanna-new-chat, .kanna-search'

interface PressSegment {
  fromScale: number
  targetScale: number
  v0Norm: number
  zeta: number
  omega: number
  startTime: number
  durationMs: number
}

/** 生成松手回弹的缩放采样序列（保留原纯函数契约供既有调用方与单测使用）。 */
export function pressReleaseScaleSamples(fromScale: number, count = 24): number[] {
  const progress = sampleSpringProgress(0.5, 42, 260, 0, count)
  return progress.map((p, i) => (i === count ? 1 : Math.round((fromScale + (1 - fromScale) * p) * 10000) / 10000))
}

/** 从解析段在 now 时刻的真实位置与速度（纯时钟推算，不强制触发样式重算）。 */
export function segmentStateAt(seg: PressSegment, now: number): { scale: number; velocity: number } {
  const tSec = Math.min(seg.durationMs, Math.max(0, now - seg.startTime)) / 1000
  const p = springProgressAt(seg.zeta, seg.omega, tSec, seg.v0Norm)
  const span = seg.targetScale - seg.fromScale
  return { scale: seg.fromScale + span * p.progress, velocity: span * p.velocity }
}

export function initPressSpring(): void {
  if (typeof window === 'undefined' || typeof Element.prototype.animate !== 'function') return
  const w = window as unknown as Record<string, unknown>
  if (w.__maxmaPressSpringInstalled) return
  w.__maxmaPressSpringInstalled = true

  const segments = new WeakMap<HTMLElement, PressSegment>()
  const activeAnims = new WeakMap<HTMLElement, Animation>()
  let pressedEl: HTMLElement | null = null

  const reduced = () =>
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const cancelAnim = (el: HTMLElement) => {
    const prev = activeAnims.get(el)
    if (prev) {
      activeAnims.delete(el)
      prev.cancel()
    }
  }

  const runSegment = (el: HTMLElement, targetScale: number, zeta: number, omega: number, durationMs: number) => {
    cancelAnim(el)
    const now = performance.now()
    const prev = segments.get(el)
    const cur = prev ? segmentStateAt(prev, now) : { scale: Number.parseFloat(getComputedStyle(el).scale) || 1, velocity: 0 }
    el.classList.add('is-press-springing')
    const delta = targetScale - cur.scale
    if (reduced() || (Math.abs(delta) < 0.0002 && Math.abs(cur.velocity) < 0.02)) {
      el.style.scale = String(targetScale)
      el.classList.remove('is-press-springing')
      segments.delete(el)
      return
    }
    const v0Norm = Math.max(-80, Math.min(80, delta !== 0 ? cur.velocity / delta : 0))
    const seg: PressSegment = { fromScale: cur.scale, targetScale, v0Norm, zeta, omega, startTime: now, durationMs }
    segments.set(el, seg)
    const frames = sampleSpringProgress(zeta, omega, durationMs, v0Norm, 40)
      .map((p) => ({ scale: String(Math.round((cur.scale + delta * p) * 10000) / 10000) }))
    const anim = el.animate(frames, { duration: durationMs, easing: 'linear', fill: 'forwards' })
    activeAnims.set(el, anim)
    anim.onfinish = () => {
      if (activeAnims.get(el) !== anim) return
      activeAnims.delete(el)
      segments.delete(el)
      // 先把终态写到 inline scale，再取消 forwards 动画，避免一帧回跳。
      el.style.scale = String(targetScale)
      anim.cancel()
      // 松手后交还给 CSS 原有 scale 规则（松开态 scale:1 由 inline 保持到下次按下清理）。
      if (targetScale === 1) {
        requestAnimationFrame(() => {
          if (!activeAnims.has(el) && !pressedEl) {
            el.style.scale = ''
            el.classList.remove('is-press-springing')
          }
        })
      } else {
        el.classList.remove('is-press-springing')
      }
    }
  }

  const release = (el: HTMLElement | null) => {
    if (!el) return
    if (pressedEl === el) pressedEl = null
    runSegment(el, 1, 0.62, 38, 360)
  }

  const onDown = (event: PointerEvent) => {
    if (event.button !== 0 || reduced()) return
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>(PRESS_SELECTOR) : null
    if (!target || target.matches(':disabled, [disabled], [aria-disabled="true"]')) return
    if (pressedEl && pressedEl !== target) release(pressedEl)
    pressedEl = target
    // 按下快、略过冲：zeta=0.86 阻尼比 + 目标 0.96，打断时继承松手回弹的速度自然下潜。
    runSegment(target, 0.96, 0.86, 46, 260)
  }

  window.addEventListener('pointerdown', onDown, { passive: true })
  window.addEventListener('pointerup', () => { release(pressedEl) }, { passive: true })
  window.addEventListener('pointercancel', () => { release(pressedEl) }, { passive: true })
  window.addEventListener('blur', () => { release(pressedEl) })
}
