/**
 * motion-springs.ts — 全站共享的物理弹簧参数与解析解（纯函数，可确定性单测）。
 *
 * 与 solid-glass.css @theme 中的 CSS linear() 曲线一一对应：
 * - gentle：阻尼比 ζ=0.92，零超调（CSS 用于面板位移；JS 用于大跨度共享布局）
 * - snappy：阻尼比 ζ=0.72，首峰 +3.8%（浮层、Tab 滑块、图标）
 * - bounce：阻尼比 ζ=0.58，首峰 +10.7%（按压松手回弹、徽标弹出）
 *
 * JS 弹簧只驱动 transform/scale/opacity（合成器属性），reduced-motion 下调用方退化为 duration:0。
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
