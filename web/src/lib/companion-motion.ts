/**
 * companion-motion.ts — 液态悬浮球动效纯函数时间轴（零 DOM 依赖，可确定性单测）。
 *
 * 三段节奏（用户拍板 DEC-03）：
 *   ① 0–340ms 液态蠕动：主球非等比压扁拉伸 + 6 个液滴带欠阻尼弹簧流向目标，叠加正弦微扰；
 *   ② 260–560ms “咚”一下变大：阻尼弹簧刚度 420/阻尼 27（阻尼比 ζ≈0.66，峰值过冲约 6%）迅速放大过冲回落；
 *   ③ 540–960ms 双抖动 + 全屏液态波浪：窗口固定前抖两下，同时快照 WebGL 两个径向波源起波，最后所有变换归零。
 */
export const COMPANION_MOTION_SPEC = {
  fullDurationMs: 960,
  reverseDurationMs: 720,
  morphLightDurationMs: 360,
  reducedDurationMs: 160,
  gooEndMs: 340,
  popStartMs: 260,
  popEndMs: 560,
  soundAtMs: 410,
  shakeStartMs: 540,
  shakeEndMs: 960,
  waveImpulseMs: [560, 745],
  dropletCount: 6,
  filter: { stdDeviation: 10, alphaMult: 20, alphaOffset: -9 },
  popSpring: { stiffness: 420, damping: 24, mass: 1 },
  dropletSpring: { stiffness: 280, damping: 17, mass: 1 },
  reverseSpring: { stiffness: 320, damping: 24, mass: 1 },
} as const

export interface Rect { x: number; y: number; width: number; height: number }
export interface Vec2 { x: number; y: number }

export interface SpringParams { stiffness: number; damping: number; mass: number }

/** 解析欠/临界/过阻尼弹簧阶跃响应 s(t)，t 单位秒，s(0)=0，稳态为 1（欠阻尼带自然过冲）。 */
export function springAt(tSec: number, p: SpringParams = COMPANION_MOTION_SPEC.popSpring): number {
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

export function lerp(a: number, b: number, p: number): number {
  return a + (b - a) * p
}

export function rectAtProgress(from: Rect, to: Rect, p: number): Rect {
  return {
    x: lerp(from.x, to.x, p),
    y: lerp(from.y, to.y, p),
    width: lerp(from.width, to.width, p),
    height: lerp(from.height, to.height, p),
  }
}

/** 双抖动位移：首尾严格为 0；540–960ms 内宽峰正反双摆（包络宽、掉一帧也能采到大位移，纯位移零旋转重栅格）。 */
export function shakeOffsetAt(tMs: number): { x: number; y: number; rotateDeg: number } {
  if (tMs <= 540 || tMs >= 960) return { x: 0, y: 0, rotateDeg: 0 }
  const u = (tMs - 540) / 420
  const env = Math.sin(u * Math.PI)
  const x = Math.sin(u * Math.PI * 4) * env * 18
  const y = Math.sin(u * Math.PI * 2) * env * 4
  return {
    x: Math.abs(x) < 0.05 ? 0 : Number(x.toFixed(3)),
    y: Math.abs(y) < 0.05 ? 0 : Number(y.toFixed(3)),
    rotateDeg: 0,
  }
}

/** 全屏波浪振幅包络：拍 3 期间平滑淡入淡出（0..1）。 */
export function waveEnvelopeAt(tMs: number): number {
  if (tMs <= 540 || tMs >= 960) return 0
  const u = (tMs - 540) / 420
  return Math.sin(Math.min(1, u * 5) * Math.PI * 0.5) * Math.pow(1 - u, 1.25)
}

/** 6 个液滴在目标矩形内的分散终点（四角 + 左右中点）。 */
export function dropletTargets(to: Rect): Vec2[] {
  const padX = to.width * 0.28
  const padY = to.height * 0.32
  return [
    { x: to.x + padX, y: to.y + padY },
    { x: to.x + to.width - padX, y: to.y + padY },
    { x: to.x + to.width - padX, y: to.y + to.height - padY },
    { x: to.x + padX, y: to.y + to.height - padY },
    { x: to.x + to.width * 0.5, y: to.y + padY * 0.8 },
    { x: to.x + to.width * 0.5, y: to.y + to.height - padY * 0.8 },
  ]
}

export interface DropletFrame { x: number; y: number; radius: number; opacity: number; scaleX: number; scaleY: number }

export function dropletFrame(index: number, tMs: number, from: Rect, to: Rect): DropletFrame {
  const clampedT = Math.max(0, Math.min(380, tMs))
  const tSec = clampedT / 1000
  const springP = Math.max(0, springAt(tSec, COMPANION_MOTION_SPEC.dropletSpring))
  const baseTarget = dropletTargets(to)[index % 6]!
  const cx = from.x + from.width / 2
  const cy = from.y + from.height / 2
  // 蠕动相位微扰：前 260ms 明显，随后在拍 2 中收敛归零。
  const wiggleEnv = Math.max(0, 1 - clampedT / 320)
  const phase = index * 1.047
  const wx = Math.sin(clampedT * 0.045 + phase) * 14 * wiggleEnv
  const wy = Math.cos(clampedT * 0.052 + phase * 1.3) * 14 * wiggleEnv
  const fade = Math.max(0, Math.min(1, (360 - clampedT) / 110))
  return {
    x: lerp(cx, baseTarget.x, springP) + wx,
    y: lerp(cy, baseTarget.y, springP) + wy,
    radius: lerp(from.width * 0.28, Math.max(18, Math.min(to.width, to.height) * 0.035), Math.min(1, springP)),
    opacity: fade,
    scaleX: 1 + 0.35 * wiggleEnv * Math.sin(clampedT * 0.06 + phase),
    scaleY: 1 + 0.3 * wiggleEnv * Math.cos(clampedT * 0.055 + phase),
  }
}

export interface MorphFrame {
  rect: Rect
  borderRadiusPx: number
  gooeyActive: boolean
  shake: { x: number; y: number; rotateDeg: number }
  waveAmp: number
  opacity: number
  scale: number
  done: boolean
}

/** 正向完整三段求值：t ∈ [0, 960]；done 后 rect 精确等于 to，变换严格归零。 */
export function fullMorphFrameAt(tMs: number, from: Rect, to: Rect, opts: { reduced?: boolean } = {}): MorphFrame {
  if (opts.reduced) {
    const u = Math.max(0, Math.min(1, tMs / COMPANION_MOTION_SPEC.reducedDurationMs))
    return {
      rect: u >= 1 ? { ...to } : to,
      borderRadiusPx: u >= 1 ? 0 : 14,
      gooeyActive: false,
      shake: { x: 0, y: 0, rotateDeg: 0 },
      waveAmp: 0,
      opacity: u,
      scale: 0.98 + 0.02 * u,
      done: u >= 1,
    }
  }
  if (tMs >= COMPANION_MOTION_SPEC.fullDurationMs) {
    return { rect: { ...to }, borderRadiusPx: 0, gooeyActive: false, shake: { x: 0, y: 0, rotateDeg: 0 }, waveAmp: 0, opacity: 1, scale: 1, done: true }
  }
  const t = Math.max(0, tMs)
  // 拍 1 轻微预膨胀（液态蓄力），拍 2 主弹簧推进
  const charge = Math.min(1, t / 260)
  const preRect = {
    x: from.x - from.width * 0.08 * charge,
    y: from.y - from.height * 0.08 * charge,
    width: from.width * (1 + 0.16 * charge),
    height: from.height * (1 + 0.06 * charge),
  }
  const popP = t <= COMPANION_MOTION_SPEC.popStartMs ? 0 : springAt((t - COMPANION_MOTION_SPEC.popStartMs) / 1000, COMPANION_MOTION_SPEC.popSpring)
  const rect = rectAtProgress(preRect, to, Math.max(0, popP))
  // 圆角随尺寸扩张收敛到直角：小球 50% 半径 → 中间小圆角 → 0。
  const maxR = Math.min(rect.width, rect.height) / 2
  const radiusRatio = t < 260 ? 1 - 0.15 * charge : Math.max(0, 1 - (t - 260) / 300)
  const borderRadiusPx = t < 260 ? maxR * (1 - 0.06 * charge) : maxR * Math.pow(Math.max(0, radiusRatio), 2)
  return {
    rect,
    borderRadiusPx,
    gooeyActive: t < 380,
    shake: shakeOffsetAt(t),
    waveAmp: waveEnvelopeAt(t),
    opacity: 1,
    scale: 1,
    done: false,
  }
}

/** 反向收拢（full → compact/orb）：720ms 简化三段，不做剧烈双抖，只留一次温和回弹。 */
export function reverseMorphFrameAt(tMs: number, from: Rect, to: Rect, reduced = false): MorphFrame {
  if (reduced) return fullMorphFrameAt(tMs * (COMPANION_MOTION_SPEC.fullDurationMs / COMPANION_MOTION_SPEC.reducedDurationMs), from, to, { reduced: true })
  if (tMs >= COMPANION_MOTION_SPEC.reverseDurationMs) {
    return { rect: { ...to }, borderRadiusPx: Math.min(to.width, to.height) / 2, gooeyActive: false, shake: { x: 0, y: 0, rotateDeg: 0 }, waveAmp: 0, opacity: 1, scale: 1, done: true }
  }
  const p = Math.max(0, springAt((tMs - 120) / 1000, COMPANION_MOTION_SPEC.reverseSpring))
  const pp = tMs < 120 ? 0 : p
  const rect = rectAtProgress(from, to, pp)
  const targetR = Math.min(to.width, to.height) / 2
  const u = Math.min(1, Math.max(0, (tMs - 80) / 520))
  const borderRadiusPx = lerp(0, targetR, u)
  const waveT = (tMs / 220) * 540
  return {
    rect,
    borderRadiusPx,
    gooeyActive: tMs < 420,
    shake: { x: 0, y: 0, rotateDeg: 0 },
    waveAmp: tMs < 220 ? 0.35 * waveEnvelopeAt(waveT + 100) : 0,
    opacity: 1,
    scale: 1,
    done: false,
  }
}

/** orb ⇄ compact 轻量液态展开（360ms）。 */
export function lightMorphFrameAt(tMs: number, from: Rect, to: Rect, reduced = false): MorphFrame {
  if (reduced) return fullMorphFrameAt(tMs * (COMPANION_MOTION_SPEC.fullDurationMs / COMPANION_MOTION_SPEC.reducedDurationMs), from, to, { reduced: true })
  const total = COMPANION_MOTION_SPEC.morphLightDurationMs
  if (tMs >= total) {
    return { rect: { ...to }, borderRadiusPx: 18, gooeyActive: false, shake: { x: 0, y: 0, rotateDeg: 0 }, waveAmp: 0, opacity: 1, scale: 1, done: true }
  }
  const p = Math.max(0, springAt(Math.max(0, tMs - 30) / 1000, { stiffness: 360, damping: 25, mass: 1 }))
  const rect = rectAtProgress(from, to, p)
  const ratio = Math.min(1, Math.max(0, tMs / total))
  return {
    rect,
    borderRadiusPx: lerp(Math.min(from.width, from.height) / 2, 18, ratio),
    gooeyActive: tMs < 260,
    shake: { x: 0, y: 0, rotateDeg: 0 },
    waveAmp: 0,
    opacity: 1,
    scale: 1,
    done: false,
  }
}

/**
 * 纯矢量液态闭合曲线（Catmull-Rom → 三次贝塞尔闭合 spline，零 SVG blur 滤镜开销，边缘锐利）：
 * 从球形态（正弦微扰有机圆）插值到目标圆角矩形的周界控制点，拍 2 用过冲弹簧溢出目标轮廓形成“咚”的弹性拉伸。
 */
export function blobPathAt(tMs: number, from: Rect, to: Rect): string {
  const N = 12
  const pts: Array<[number, number]> = []
  const wobbleP = Math.max(0, 1 - tMs / 360)
  const popP = tMs <= COMPANION_MOTION_SPEC.popStartMs ? 0 : springAt((tMs - COMPANION_MOTION_SPEC.popStartMs) / 1000, COMPANION_MOTION_SPEC.popSpring)
  const cx0 = from.x + from.width / 2
  const cy0 = from.y + from.height / 2
  const rBase = from.width / 2
  const targetCx = to.x + to.width / 2
  const targetCy = to.y + to.height / 2
  for (let i = 0; i < N; i++) {
    const theta = (i / N) * Math.PI * 2
    const wob = 1 + 0.16 * wobbleP * Math.sin(tMs * 0.038 + i * 1.9) + 0.07 * wobbleP * Math.cos(tMs * 0.057 - i * 2.3)
    const ox = cx0 + Math.cos(theta) * rBase * wob
    const oy = cy0 + Math.sin(theta) * rBase * wob
    // 目标轮廓沿角度投射到圆角矩形边界（比四角矩形更柔润，圆角半径随进度收敛）
    const dirX = Math.cos(theta)
    const dirY = Math.sin(theta)
    const halfW = to.width / 2
    const halfH = to.height / 2
    const scaleToEdge = Math.min(Math.abs(dirX) < 1e-6 ? Infinity : halfW / Math.abs(dirX), Math.abs(dirY) < 1e-6 ? Infinity : halfH / Math.abs(dirY))
    const tx = targetCx + dirX * scaleToEdge * Math.max(0.2, popP)
    const ty = targetCy + dirY * scaleToEdge * Math.max(0.2, popP)
    const lp = Math.min(1, Math.max(0, popP))
    pts.push([lerp(ox, tx, lp), lerp(oy, ty, lp)])
  }
  let d = `M${pts[0]![0].toFixed(1)},${pts[0]![1].toFixed(1)}`
  for (let i = 0; i < N; i++) {
    const p0 = pts[(i - 1 + N) % N]!
    const p1 = pts[i]!
    const p2 = pts[(i + 1) % N]!
    const p3 = pts[(i + 2) % N]!
    const c1x = p1[0] + (p2[0] - p0[0]) / 6
    const c1y = p1[1] + (p2[1] - p0[1]) / 6
    const c2x = p2[0] - (p3[0] - p1[0]) / 6
    const c2y = p2[1] - (p3[1] - p1[1]) / 6
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`
  }
  return `${d} Z`
}

/** Web Audio 合成极轻低频「咚」音效：95Hz → 42Hz，0.11s，峰值 ≤0.12。 */
export function playPopSound(ctx: AudioContext | null, enabled = true, reduced = false): void {
  if (!ctx || !enabled || reduced || ctx.state === 'closed') return
  try {
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    const now = ctx.currentTime
    osc.type = 'sine'
    osc.frequency.setValueAtTime(95, now)
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.11)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.linearRampToValueAtTime(0.12, now + 0.006)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + 0.13)
  } catch { /* 音频不可用静默跳过，不影响动效 */ }
}
