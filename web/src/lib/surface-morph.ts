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
