/**
 * motion-springs.ts — 全站共享的物理弹簧参数与解析解（纯函数，可确定性单测）。
 *
 * 与 solid-glass.css @theme 中的 CSS linear() 曲线一一对应：
 * - gentle：阻尼比 ζ=0.92，零超调（CSS 用于面板位移；JS 用于大跨度共享布局）
 * - snappy：阻尼比 ζ=0.72，首峰 +3.8%（浮层、Tab 滑块、图标）
 * - bounce：阻尼比 ζ=0.58，首峰 +10.7%（按压松手回弹、徽标弹出）
 *
 * 新增带初速度（initial velocity）的解析解，用于指针快速打断/换向时的速度连续交接：
 * 新一段弹簧从当前真实位置与当前真实速度起步，不再以零初速度重新起跳。
 * JS 弹簧只驱动 transform/scale/opacity（合成器属性），reduced-motion 下调用方退化为时长 0。
 */
import type { Transition } from 'motion/react'

export const SPRING_LAYOUT: Transition = { type: 'spring', stiffness: 360, damping: 34, mass: 0.9 }
export const SPRING_POP: Transition = { type: 'spring', stiffness: 420, damping: 34, mass: 0.85 }
export const SPRING_MODAL: Transition = { type: 'spring', stiffness: 380, damping: 32, mass: 0.9 }

/** 欠阻尼二阶弹簧单位阶跃响应 x(t)（t 单位秒），x(0)=0、稳态=1，终态严格收敛。 */
export function springStepValue(zeta: number, omega: number, tSec: number): number {
  if (tSec <= 0) return 0
  if (zeta >= 1) return 1 - Math.exp(-omega * tSec) * (1 + omega * tSec)
  const wd = omega * Math.sqrt(1 - zeta * zeta)
  return 1 - Math.exp(-zeta * omega * tSec) * (Math.cos(wd * tSec) + ((zeta * omega) / wd) * Math.sin(wd * tSec))
}

/**
 * 齐次阻尼谐振子自由衰减响应 y(t)：初位移 y0、初速度 v0（单位/秒），稳态收敛到 0。
 * 支持欠阻尼（ζ<1）、临界阻尼（ζ≈1）、过阻尼（ζ>1）三种情形，y(0) 与 y'(0) 数学上严格成立。
 */
export function springDecayValue(zeta: number, omega: number, tSec: number, y0: number, v0: number): number {
  if (tSec <= 0) return y0
  if (zeta < 1 - 1e-6) {
    const wd = omega * Math.sqrt(1 - zeta * zeta)
    const b = (v0 + zeta * omega * y0) / wd
    return Math.exp(-zeta * omega * tSec) * (y0 * Math.cos(wd * tSec) + b * Math.sin(wd * tSec))
  }
  if (zeta <= 1 + 1e-6) {
    return Math.exp(-omega * tSec) * (y0 + (v0 + omega * y0) * tSec)
  }
  const root = Math.sqrt(zeta * zeta - 1)
  const r1 = -omega * (zeta - root)
  const r2 = -omega * (zeta + root)
  const a = (v0 - r2 * y0) / (r1 - r2)
  const b = y0 - a
  return a * Math.exp(r1 * tSec) + b * Math.exp(r2 * tSec)
}

/** springDecayValue 的精确时间导数 dy/dt（单位/秒）。 */
export function springDecayVelocity(zeta: number, omega: number, tSec: number, y0: number, v0: number): number {
  if (tSec <= 0) return v0
  if (zeta < 1 - 1e-6) {
    const wd = omega * Math.sqrt(1 - zeta * zeta)
    const a = zeta * omega
    const b = (v0 + a * y0) / wd
    return Math.exp(-a * tSec) * ((-a * y0 + b * wd) * Math.cos(wd * tSec) + (-a * b - y0 * wd) * Math.sin(wd * tSec))
  }
  if (zeta <= 1 + 1e-6) {
    const c = v0 + omega * y0
    return Math.exp(-omega * tSec) * (c - omega * (y0 + c * tSec))
  }
  const root = Math.sqrt(zeta * zeta - 1)
  const r1 = -omega * (zeta - root)
  const r2 = -omega * (zeta + root)
  const a = (v0 - r2 * y0) / (r1 - r2)
  const b = y0 - a
  return a * r1 * Math.exp(r1 * tSec) + b * r2 * Math.exp(r2 * tSec)
}

/**
 * 归一化弹簧进度 s(t)：s(0)=0、s(∞)=1，初速度（进度变化率，单位 1/秒）为 v0Norm。
 * 返回值同时给出 s(t) 与 ds/dt(t)，供打断时无差分误差地读取当前位置和速度。
 */
export function springProgressAt(
  zeta: number,
  omega: number,
  tSec: number,
  v0Norm = 0,
): { progress: number; velocity: number } {
  if (tSec <= 0) return { progress: 0, velocity: v0Norm }
  // 剩余量 r(t) 满足 r(0)=1、r'(0)=-v0Norm，进度 s=1-r、ds/dt=-dr/dt。
  const r = springDecayValue(zeta, omega, tSec, 1, -v0Norm)
  const dr = springDecayVelocity(zeta, omega, tSec, 1, -v0Norm)
  return { progress: 1 - r, velocity: -dr }
}

/** 为 WAAPI 生成均匀时间采样的归一化弹簧轨迹（末点强制精确为 1，配合 easing:'linear' 使用）。 */
export function sampleSpringProgress(
  zeta: number,
  omega: number,
  durationMs: number,
  v0Norm = 0,
  steps = 40,
): number[] {
  const out: number[] = []
  for (let i = 0; i <= steps; i += 1) {
    const t = (durationMs / 1000) * (i / steps)
    out.push(springProgressAt(zeta, omega, t, v0Norm).progress)
  }
  out[0] = 0
  out[steps] = 1
  return out
}
