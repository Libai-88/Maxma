/**
 * liquid-reveal.ts — 形态切换的"液体灌注"时间轴（零 DOM 依赖，可确定性单测）。
 *
 * 取代旧的 DEC-03 三段秀（蠕动 → 咚 → 双抖 + 全屏波浪，960ms）。
 * 2026-12-25 真机复盘的结论：旧方案是"事后补演"——原生窗口先 setBounds 跳到目标，
 * 之后才在已经到位的窗口里，从"旧窗口在新坐标系里的位置"（常常是窗口外负数）
 * 把一团液体冲进来，演 960ms。用户先看到结果，再看一遍结果的解释动画，
 * 中途内容还被压到 0.5 透明度，观感是"为了加而加"。
 *
 * 新契约 DEC-03-R1：窗口一步到位，内容像液体灌进这个新容器——
 *   ① 一次欠阻尼弹簧（ζ≈0.70，过冲≤5%，回弹一次即止，绝不抖动）；
 *   ② clip-path 圆角膜从 (14% 22% round 28px) 展开到 (0 round 0)，形状先"水膜"后"矩形"；
 *   ③ 透明度在前 55% 就满，让用户尽早看清界面；
 *   ④ 全程零位移、零全屏波浪、零抓屏、零音效。
 *
 * 判据：动效解释变化，不表演变化。任何一段如果删掉后用户看不出区别，就不该存在。
 */

export interface SpringParams {
  stiffness: number
  damping: number
  mass: number
}

/**
 * 弹簧参数经反推选定：wn = √900 = 30 rad/s，ζ = 42 / (2·√900) = 0.70，
 * 峰值时间 π/(wn·√(1-ζ²)) ≈ 147ms，过冲 e^(-ζπ/√(1-ζ²)) ≈ 4.6%。
 * 取 147ms 是为了让 180–260ms 的三档时长都能"越过峰值再落回"，否则动画会在
 * 还没到顶的时候被硬切断，观感是"卡住"而不是"弹到位"。
 */
export const LIQUID_REVEAL_SPEC = {
  spring: { stiffness: 900, damping: 42, mass: 1 } as SpringParams,
  /** 各切法的时长（ms）。峰值 147ms，故最短一档也不低于 160ms。 */
  enterMs: {
    orbToCompact: 220,
    compactToFull: 260,
    fullToCompact: 180,
    fullToOrb: 160,
  },
  reducedMs: 120,
  /** 透明度在这个进度前就到 1，避免"半透明界面陪跑"。 */
  opacityShare: 0.55,
  scaleFrom: 0.94,
  insetXFrom: 0.14,
  insetYFrom: 0.22,
  radiusFromPx: 28,
  /**
   * 终态圆角必须为 0：面板窗是非透明矩形窗口，内容若收在 12px 圆角，
   * 全屏态四角会漏出窗口底色；且 hook 结束时把 clip-path 置为 none，
   * 从 12px 硬跳到 0 会多一次不可解释的跳变。
   */
  radiusToPx: 0,
} as const

export type RevealKind = keyof typeof LIQUID_REVEAL_SPEC.enterMs

export interface RevealFrame {
  /** 0..1，动画结束严格为 1 */
  opacity: number
  /** 内容缩放，起点 scaleFrom，末尾回 1（允许极小过冲） */
  scale: number
  /** clip-path inset 的水平/垂直内缩比例，0 表示贴满 */
  insetX: number
  insetY: number
  /** clip-path 圆角，液态膜 28px → 直角 0 */
  radiusPx: number
  /** 是否已结束（t ≥ duration） */
  done: boolean
}

/** 解析欠/临界/过阻尼弹簧阶跃响应 s(t)，t 单位秒，s(0)=0，稳态为 1。 */
export function springAt(tSec: number, p: SpringParams = LIQUID_REVEAL_SPEC.spring): number {
  if (!(tSec > 0)) return 0
  const m = Math.max(1e-6, p.mass)
  const wn = Math.sqrt(p.stiffness / m)
  const zeta = p.damping / (2 * Math.sqrt(p.stiffness * m))
  if (tSec > 4) return 1
  if (zeta < 0.999) {
    const wd = wn * Math.sqrt(1 - zeta * zeta)
    const env = Math.exp(-zeta * wn * tSec)
    return 1 - env * (Math.cos(wd * tSec) + ((zeta * wn) / wd) * Math.sin(wd * tSec))
  }
  if (zeta < 1.001) return 1 - Math.exp(-wn * tSec) * (1 + wn * tSec)
  const s = Math.sqrt(zeta * zeta - 1)
  const r1 = -wn * (zeta - s)
  const r2 = -wn * (zeta + s)
  return 1 - (r2 * Math.exp(r1 * tSec) - r1 * Math.exp(r2 * tSec)) / (r2 - r1)
}

export function revealDurationMs(kind: RevealKind, reduced = false): number {
  return reduced ? LIQUID_REVEAL_SPEC.reducedMs : LIQUID_REVEAL_SPEC.enterMs[kind]
}

/**
 * 求某一时刻的揭幕帧。t 从动画开始计（ms）；结束时 opacity/scale 严格归一，
 * inset 严格为 0，保证"动画结束 == 静止态"，不会留下 1px 的错位。
 */
export function revealFrameAt(tMs: number, kind: RevealKind, reduced = false): RevealFrame {
  const dur = revealDurationMs(kind, reduced)

  // 结束时必须精确落在静止态：弹簧在有限时长处还剩万分之几的残差，
  // 若直接交给它，动画末尾会留下 scale(0.99997) 这种"永远不归位"的微错位。
  if (tMs >= dur) {
    return { opacity: 1, scale: 1, insetX: 0, insetY: 0, radiusPx: LIQUID_REVEAL_SPEC.radiusToPx, done: true }
  }

  const t = Math.max(0, tMs)

  if (reduced) {
    const u = dur <= 0 ? 1 : t / dur
    // 减动效模式：只做淡入，不缩放、不展开、不圆角——符合系统级无障碍预期。
    return { opacity: u, scale: 1, insetX: 0, insetY: 0, radiusPx: LIQUID_REVEAL_SPEC.radiusToPx, done: t >= dur }
  }

  const p = springAt(t / 1000)
  const opacity = Math.min(1, Math.max(0, p / LIQUID_REVEAL_SPEC.opacityShare))
  const scale = LIQUID_REVEAL_SPEC.scaleFrom + (1 - LIQUID_REVEAL_SPEC.scaleFrom) * p
  // p 越过 1 时 inset/圆角会轻微溢出再回落，幅度 ≤0.7%，被父级 overflow 裁掉，肉眼只见"顶到位"
  const insetX = LIQUID_REVEAL_SPEC.insetXFrom * (1 - p)
  const insetY = LIQUID_REVEAL_SPEC.insetYFrom * (1 - p)
  const radiusPx = LIQUID_REVEAL_SPEC.radiusFromPx + (LIQUID_REVEAL_SPEC.radiusToPx - LIQUID_REVEAL_SPEC.radiusFromPx) * p

  return {
    opacity,
    scale,
    insetX: Math.max(-0.01, insetX),
    insetY: Math.max(-0.01, insetY),
    radiusPx: Math.max(0, radiusPx),
    done: t >= dur,
  }
}

/** 由帧生成可直接写进 style 的 clip-path，避免调用方各写一份字符串。 */
export function revealClipPath(frame: RevealFrame): string {
  const x = (frame.insetX * 100).toFixed(2)
  const y = (frame.insetY * 100).toFixed(2)
  return `inset(${y}% ${x}% round ${frame.radiusPx.toFixed(1)}px)`
}
