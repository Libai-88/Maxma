/**
 * nav-pill-spring.ts — 侧栏共享激活胶囊（FLIP + 带初速度解析弹簧）。
 *
 * 替代原先每行一个 motion.span layoutId + LayoutGroup 的方案：
 * - 整侧栏只有一个 .kanna-nav-active-pill DOM 节点，放在 <aside> 内部、滚动区与底栏之下层叠；
 * - 布局终态直接写在 left/top/width/height（静止时 transform 为空，零合成层残留负担）；
 * - 路由切换的运动阶段用 WAAPI 驱动 transform: translate3d + scale（合成器属性），不挂 rAF 定时器；
 * - 打断时从上一段解析轨迹的时钟位置 s(t) 与速度 s'(t) 精确计算当前矩形并携带动量交接；
 * - 侧栏折叠宽度过渡 / 滚动 / 窗口缩放期间不做弹簧重启，只做带差量守卫的直接几何跟随，
 *   避免 ResizeObserver 每帧取消并重建几十个 transform 关键帧导致的主线程解析抖动。
 */
import { sampleSpringProgress, springProgressAt } from './motion-springs'

export interface PillRect { x: number; y: number; w: number; h: number }

export interface PillSegment {
  from: PillRect
  to: PillRect
  v0Norm: number
  zeta: number
  omega: number
  startTime: number
  durationMs: number
}

/** 线性插值矩形。 */
export function interpolatePillRect(from: PillRect, to: PillRect, s: number): PillRect {
  return {
    x: from.x + (to.x - from.x) * s,
    y: from.y + (to.y - from.y) * s,
    w: from.w + (to.w - from.w) * s,
    h: from.h + (to.h - from.h) * s,
  }
}

/** 给定弹簧段与时刻（performance.now() 时间戳），返回精确视觉矩形与进度速度（1/秒）。 */
export function pillSegmentAt(seg: PillSegment, nowMs: number): { rect: PillRect; velocity: number } {
  const tSec = Math.min(seg.durationMs, Math.max(0, nowMs - seg.startTime)) / 1000
  const p = springProgressAt(seg.zeta, seg.omega, tSec, seg.v0Norm)
  return { rect: interpolatePillRect(seg.from, seg.to, p.progress), velocity: p.velocity }
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

function rectNear(a: PillRect, b: PillRect, eps = 0.5): boolean {
  return Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps && Math.abs(a.w - b.w) < eps && Math.abs(a.h - b.h) < eps
}

export interface NavPillController {
  sync: (animate: boolean) => void
  dispose: () => void
}

export function createNavPillController(aside: HTMLElement, pill: HTMLElement): NavPillController {
  let seg: PillSegment | null = null
  let anim: Animation | null = null
  let resting: PillRect | null = null
  let initialized = false
  let disposed = false
  let scrollRaf = 0
  const written: Partial<PillRect> = {}
  let transformWritten = ''

  const motionPreference = window.matchMedia?.('(prefers-reduced-motion: reduce)')

  const readTarget = (): PillRect | null => {
    const row = aside.querySelector<HTMLElement>('a.kanna-nav-row[aria-current="page"]')
    if (!row) return null
    const ar = aside.getBoundingClientRect()
    const rr = row.getBoundingClientRect()
    if (rr.width < 2 || rr.height < 2) return null
    return { x: rr.left - ar.left, y: rr.top - ar.top, w: rr.width, h: rr.height }
  }

  const applyBase = (r: PillRect) => {
    const rx = Math.round(r.x * 100) / 100
    const ry = Math.round(r.y * 100) / 100
    const rw = Math.round(r.w * 100) / 100
    const rh = Math.round(r.h * 100) / 100
    if (written.x !== rx) { pill.style.left = `${rx}px`; written.x = rx }
    if (written.y !== ry) { pill.style.top = `${ry}px`; written.y = ry }
    if (written.w !== rw) { pill.style.width = `${rw}px`; written.w = rw }
    if (written.h !== rh) { pill.style.height = `${rh}px`; written.h = rh }
  }

  const setTransform = (value: string) => {
    if (transformWritten !== value) {
      pill.style.transform = value
      transformWritten = value
    }
  }

  const cancelAnim = () => {
    if (anim) {
      anim.cancel()
      anim = null
    }
  }

  const sync = (animate: boolean) => {
    if (disposed) return
    const target = readTarget()
    if (!target) {
      cancelAnim()
      seg = null
      initialized = false
      pill.hidden = true
      return
    }
    pill.hidden = false

    if (!animate || motionPreference?.matches || typeof pill.animate !== 'function') {
      if (initialized && !seg && resting && rectNear(resting, target, 0.25)) return
      cancelAnim()
      seg = null
      applyBase(target)
      setTransform('')
      resting = target
      initialized = true
      return
    }

    const now = performance.now()
    if (!initialized || !resting) {
      applyBase(target)
      setTransform('')
      resting = target
      initialized = true
      return
    }

    const cur = seg ? pillSegmentAt(seg, now) : { rect: resting, velocity: 0 }
    if (!seg && rectNear(cur.rect, target, 0.4)) return

    applyBase(target)
    resting = target
    const dx = cur.rect.x - target.x
    const dy = cur.rect.y - target.y
    const sxScale = cur.rect.w / target.w
    const syScale = cur.rect.h / target.h
    const durationMs = 300
    const zeta = 0.86
    const omega = 32
    // 携带动量交接：把上一段瞬时进度速度按比例带入新段。
    const v0Norm = seg ? clamp(cur.velocity * 0.8, -6, 12) : 0
    seg = { from: cur.rect, to: target, v0Norm, zeta, omega, startTime: now, durationMs }

    cancelAnim()
    const progressSamples = sampleSpringProgress(zeta, omega, durationMs, v0Norm, 44)
    const frames = progressSamples.map((s) => {
      const inv = 1 - s
      const tx = Math.round(dx * inv * 100) / 100
      const ty = Math.round(dy * inv * 100) / 100
      const sx = Math.round((1 + (sxScale - 1) * inv) * 10000) / 10000
      const sy = Math.round((1 + (syScale - 1) * inv) * 10000) / 10000
      return { transform: `translate3d(${tx}px, ${ty}px, 0) scale(${sx}, ${sy})` }
    })
    // 末帧 transform 恒为 identity，不加 fill：自然结束即落回已写好的目标 base，无需清理闪烁。
    const next = pill.animate(frames, { duration: durationMs, easing: 'linear' })
    anim = next
    next.onfinish = () => {
      if (anim === next) anim = null
      if (seg?.startTime === now) seg = null
    }
  }

  const onViewportChange = () => {
    if (scrollRaf) return
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0
      sync(false)
    })
  }

  const scrollEl = aside.querySelector<HTMLElement>('.kanna-sidebar-scroll')
  scrollEl?.addEventListener('scroll', onViewportChange, { passive: true })
  window.addEventListener('resize', onViewportChange, { passive: true })
  const syncMotionPreference = () => sync(false)
  motionPreference?.addEventListener('change', syncMotionPreference)

  // 折叠/展开时 CSS width 过渡驱动行宽逐帧变化，直接跟随其真实几何（sync(false) 内部有差量守卫，无冗余写样式）。
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => sync(false)) : null
  ro?.observe(aside)

  // 启动期「最近对话」列表或能力门控会异步增删行（aside 总高固定，ResizeObserver 不会触发），
  // 观察子树行增删与激活态变化：空闲时立即几何跟随；弹簧飞行中绝不打断/瞬移，只在落点后做一次校准。
  let settleTimer = 0
  const onDomMutate = () => {
    if (seg || anim) {
      if (!settleTimer) {
        settleTimer = window.setTimeout(() => {
          settleTimer = 0
          sync(false)
        }, 320)
      }
      return
    }
    onViewportChange()
  }
  const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(onDomMutate) : null
  mo?.observe(aside, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'aria-current', 'href'],
  })

  let disposedFonts = false
  document.fonts?.ready.then(() => {
    if (!disposedFonts && !disposed) sync(false)
  }).catch(() => {})

  return {
    sync,
    dispose: () => {
      disposed = true
      disposedFonts = true
      cancelAnim()
      if (scrollRaf) cancelAnimationFrame(scrollRaf)
      if (settleTimer) window.clearTimeout(settleTimer)
      scrollEl?.removeEventListener('scroll', onViewportChange)
      window.removeEventListener('resize', onViewportChange)
      motionPreference?.removeEventListener('change', syncMotionPreference)
      mo?.disconnect()
      ro?.disconnect()
    },
  }
}
