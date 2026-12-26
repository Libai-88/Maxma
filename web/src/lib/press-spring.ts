/**
 * press-spring.ts — 全局指针按压物理回弹（一次事件委托，覆盖所有匹配元素）。
 *
 * 为什么用 WAAPI 驱动 CSS 独立属性 `scale` 而不是 CSS :active 过渡：
 * 1) transition 终点固定为 1 时，无论用什么缓动函数都无法越过终点产生真实回弹；
 *    这里显式给出「回到 1 → 轻超调 1.007 → 回落 0.999 → 稳定 1」的采样轨迹。
 * 2) 只动 CSS 独立属性 `scale`、不碰 `transform`，与布局位移动画、hover 位移完全正交。
 * 3) 类 `is-press-springing` 在回弹期间暂停 CSS 的 scale 过渡，保证 WAAPI 独占该属性，
 *    结束后写 inline scale:1 再取消动画，不留任何视觉跳变。
 */
import { springStepValue } from './motion-springs'

const PRESS_SELECTOR = '.press-scale, .kanna-icon-btn, .kanna-new-chat, .kanna-search'

/** 生成松手回弹的缩放采样序列（首值严格为 fromScale，末值严格为 1，峰值约 1.008）。 */
export function pressReleaseScaleSamples(fromScale: number, count = 24): number[] {
  const out: number[] = []
  for (let i = 0; i <= count; i += 1) {
    const t = (0.26 * i) / count
    const spring = springStepValue(0.5, 42, t) // ζ=0.5 欠阻尼，首峰约 16%
    const val = fromScale + (1 - fromScale) * spring
    out.push(Math.round(val * 10000) / 10000)
  }
  out[0] = fromScale
  out[count] = 1
  return out
}

export function initPressSpring(): void {
  if (typeof window === 'undefined' || typeof Element.prototype.animate !== 'function') return
  const w = window as unknown as Record<string, unknown>
  if (w.__maxmaPressSpringInstalled) return
  w.__maxmaPressSpringInstalled = true

  const activeDown = new WeakMap<HTMLElement, Animation>()
  const activeUp = new WeakMap<HTMLElement, Animation>()
  let pressedEl: HTMLElement | null = null

  const reduced = () =>
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const stopAnim = (map: WeakMap<HTMLElement, Animation>, el: HTMLElement) => {
    const prev = map.get(el)
    if (prev) {
      map.delete(el)
      prev.cancel()
    }
  }

  const release = (el: HTMLElement | null) => {
    if (!el) return
    if (pressedEl === el) pressedEl = null
    // 先读取仍被按下动画（fill:forwards）保持的当前视觉 scale，再取消动画；
    // 若先取消再读，:active 已移除会让计算样式瞬间回到 1，丢掉回弹起点。
    const cur = Number.parseFloat(getComputedStyle(el).scale)
    stopAnim(activeDown, el)
    stopAnim(activeUp, el)
    const fromScale = Number.isFinite(cur) ? cur : 1
    if (reduced() || fromScale >= 0.999) {
      el.classList.remove('is-press-springing')
      el.style.scale = ''
      return
    }
    const frames = pressReleaseScaleSamples(fromScale).map((scale) => ({ scale: String(scale) }))
    const anim = el.animate(frames, { duration: 280, easing: 'linear', fill: 'forwards' })
    activeUp.set(el, anim)
    anim.onfinish = () => {
      if (activeUp.get(el) !== anim) return
      activeUp.delete(el)
      el.style.scale = '1'
      anim.cancel()
      el.classList.remove('is-press-springing')
    }
  }

  const onDown = (event: PointerEvent) => {
    if (event.button !== 0 || reduced()) return
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>(PRESS_SELECTOR) : null
    if (!target || target.matches(':disabled, [disabled], [aria-disabled="true"]')) return
    if (pressedEl && pressedEl !== target) release(pressedEl)
    pressedEl = target
    stopAnim(activeUp, target)
    stopAnim(activeDown, target)
    const current = Number.parseFloat(getComputedStyle(target).scale) || 1
    target.classList.add('is-press-springing')
    activeDown.set(target, target.animate(
      [{ scale: String(current) }, { scale: '0.96' }],
      { duration: 85, easing: 'cubic-bezier(0.2, 0, 0, 1)', fill: 'forwards' },
    ))
  }

  window.addEventListener('pointerdown', onDown, { passive: true })
  window.addEventListener('pointerup', () => { release(pressedEl) }, { passive: true })
  window.addEventListener('pointercancel', () => { release(pressedEl) }, { passive: true })
  window.addEventListener('blur', () => { release(pressedEl) })
}
