/**
 * surface-morph.ts — 形态切换时"内容层"的入场时序（纯函数，可确定性单测）。
 *
 * 与主进程 `companion-window.cjs` 的分工（DEC-10）：
 * - 窗口几何（x/y/宽/高）由主进程逐帧 setBounds 补间，是**唯一**的形变来源；
 * - 渲染层只负责内容在这块正在变化的容器里淡入，不再画 clip 遮罩、不再缩放整个面板。
 *
 * 旧实现（2026-12-25 前）把"液体灌注"遮罩叠在已经跳变完成的窗口上，两层时序不同步，
 * 观感是"窗口先闪一下、再演一遍解释动画"。现在内容只做两件事：
 * 前 60% 把不透明度从 0.35 提到 1，同时从 0.985 回到 1 的极小缩放（提供"落定"的手感），
 * 时长严格等于主进程形变时长，两者同一时钟起跑。
 */

export interface MorphHint {
  /** 主进程形变时长（ms）；缺省或异常时回落到 DEFAULT_MORPH_MS */
  durationMs?: number
  toMode?: string
}

export interface MorphContentTiming {
  durationMs: number
  easing: string
  opacityFrom: number
  scaleFrom: number
}

export const DEFAULT_MORPH_MS = 220
/** 内容在形变的这个比例处就已完全不透明，避免"半透明界面陪跑"整段动画。 */
export const CONTENT_OPACITY_SHARE = 0.6
export const CONTENT_OPACITY_FROM = 0.35
export const CONTENT_SCALE_FROM = 0.985
export const CONTENT_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'
export const REDUCED_MORPH_MS = 0

/** 主进程给不出时长（老版本 / 事件丢失）时按默认值走，绝不产生 0ms 的"闪切"。 */
export function resolveMorphDuration(morph: MorphHint | null | undefined, reduced = false): number {
  if (reduced) return REDUCED_MORPH_MS
  const raw = Number(morph?.durationMs)
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_MORPH_MS
  return Math.min(600, Math.max(80, Math.round(raw)))
}

export function morphContentTiming(morph: MorphHint | null | undefined, reduced = false): MorphContentTiming {
  return {
    durationMs: resolveMorphDuration(morph, reduced),
    easing: CONTENT_EASING,
    // 减动效模式只保留一层极轻的淡入，不做缩放。
    opacityFrom: reduced ? 0.85 : CONTENT_OPACITY_FROM,
    scaleFrom: reduced ? 1 : CONTENT_SCALE_FROM,
  }
}

/** 供测试与调试：内容层在某个时刻的理论不透明度（0..1，末端严格 1）。 */
export function contentOpacityAt(elapsedMs: number, timing: MorphContentTiming): number {
  if (timing.durationMs <= 0) return 1
  const t = Math.max(0, Math.min(1, elapsedMs / timing.durationMs))
  const u = Math.min(1, t / CONTENT_OPACITY_SHARE)
  if (u >= 1) return 1
  return timing.opacityFrom + (1 - timing.opacityFrom) * u
}

/* ------------------------------------------------------------------ *
 * v2.8.31 固定舞台等比缩放形变（C0 连续、零逐帧 DOM 重排、缩放永不超过 1）
 * ------------------------------------------------------------------ */

export interface ScreenRect {
  x: number
  y: number
  width: number
  height: number
}

export interface StageMorphInput extends MorphHint {
  fromMode?: string
  toMode?: string
  fromScreen?: ScreenRect
  toScreen?: ScreenRect
}

export interface StageMorphSpec {
  durationMs: number
  toMode: string
  from: ScreenRect
  to: ScreenRect
  stageWidth: number
  stageHeight: number
  collapsing: boolean
  reduced: boolean
}

export interface StageFrame {
  scale: number
  x: number
  y: number
  opacity: number
}

const FALLBACK_RECT: ScreenRect = { x: 0, y: 0, width: 420, height: 680 }

function sanitizeRect(r: ScreenRect | undefined, fallback: ScreenRect): ScreenRect {
  if (!r || !(r.width > 0) || !(r.height > 0)) return { ...fallback }
  return { x: Number(r.x) || 0, y: Number(r.y) || 0, width: Number(r.width), height: Number(r.height) }
}

/** 与主进程 springStep 完全一致的阻尼谐振子阶跃响应（零初速起步，区间严格 0→1）。 */
function springStep(t: number, zeta: number, uEnd: number): number {
  const clamped = Math.max(0, Math.min(1, t))
  if (clamped <= 0) return 0
  if (clamped >= 1) return 1
  if (zeta >= 1) {
    const rc = (u: number) => 1 - Math.exp(-u) * (1 + u)
    return rc(clamped * uEnd) / rc(uEnd)
  }
  const wd = Math.sqrt(1 - zeta * zeta)
  const response = (u: number) => 1 - Math.exp(-zeta * u) * (Math.cos(wd * u) + (zeta / wd) * Math.sin(wd * u))
  return response(clamped * uEnd) / response(uEnd)
}

/** 与主进程 easeOutLiquid 完全一致：ζ=0.8 零初速弹簧（峰值 +0.79% 轻吸后归位）。 */
export function easeMorphLiquid(t: number): number {
  return springStep(t, 0.8, 6.8)
}

/** 与主进程 easeOutQuint 完全一致：临界阻尼 ζ=1 零初速曲线（目标贴屏不过冲；函数名保留兼容）。 */
export function easeMorphQuint(t: number): number {
  return springStep(t, 1, 5.6)
}

export function buildStageMorphSpec(input: StageMorphInput | null | undefined, reduced = false): StageMorphSpec {
  const m = input || {}
  const toMode = m.toMode || 'compact'
  const from = sanitizeRect(m.fromScreen, FALLBACK_RECT)
  const to = sanitizeRect(m.toScreen, FALLBACK_RECT)
  const collapsing = toMode === 'orb'
  return {
    durationMs: resolveMorphDuration(m, reduced),
    toMode,
    from,
    to,
    // 展开方向：舞台固定为目标内容尺寸，DOM 只排版一次，全程不穿过响应式断点；
    // 收球方向：舞台固定为当前面板尺寸，围绕中心折叠淡出，不再把文字挤碎进 72px。
    stageWidth: Math.max(120, Math.round(collapsing ? from.width : to.width)),
    stageHeight: Math.max(120, Math.round(collapsing ? from.height : to.height)),
    collapsing,
    reduced,
  }
}

export function morphStageFrameAt(elapsedMs: number, spec: StageMorphSpec): StageFrame {
  const t = spec.durationMs <= 0 ? 1 : Math.max(0, Math.min(1, elapsedMs / spec.durationMs))
  if (t >= 1 || spec.reduced) return { scale: 1, x: 0, y: 0, opacity: 1 }
  const liquid = spec.toMode !== 'full'
  const k = liquid ? easeMorphLiquid(t) : easeMorphQuint(t)
  const winW = spec.from.width + (spec.to.width - spec.from.width) * k
  const winH = spec.from.height + (spec.to.height - spec.from.height) * k

  let scale: number
  let opacity: number
  if (spec.collapsing) {
    scale = 1 - 0.42 * Math.min(1, Math.max(0, k))
    opacity = t < 0.45 ? 1 : Math.max(0, 1 - (t - 0.45) / 0.5)
  } else {
    // 只缩小、永不放大超过 1：GPU 纹理只做降采样，绝不因上采样发糊；
    // 舞台内部 CSS 宽度恒为 stageWidth，文字不折行、断点不翻转。
    scale = Math.min(1, winW / spec.stageWidth, winH / spec.stageHeight)
    opacity = Math.min(1, 0.78 + 0.22 * Math.min(1, t / 0.3))
  }
  return {
    scale,
    x: (winW - spec.stageWidth * scale) / 2,
    y: (winH - spec.stageHeight * scale) / 2,
    opacity,
  }
}
