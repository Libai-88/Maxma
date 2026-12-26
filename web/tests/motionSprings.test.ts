import { describe, expect, test } from 'bun:test'
import { SPRING_LAYOUT, SPRING_POP, springProgressAt, springStepValue } from '../src/lib/motion-springs'
import { pressReleaseScaleSamples } from '../src/lib/press-spring'

describe('物理弹簧曲线与按压回弹采样（v2.8.31）', () => {
  test('欠阻尼阶跃响应：起点 0、收敛到 1，阻尼越小过冲越明显', () => {
    expect(springStepValue(0.92, 28, 0)).toBe(0)
    expect(springStepValue(0.72, 34, 0)).toBe(0)
    let gentleMax = 0
    let snappyMax = 0
    for (let i = 0; i <= 400; i += 1) {
      const t = i / 1000
      gentleMax = Math.max(gentleMax, springStepValue(0.92, 28, t))
      snappyMax = Math.max(snappyMax, springStepValue(0.72, 34, t))
    }
    expect(gentleMax).toBeLessThan(1.001)
    expect(snappyMax).toBeGreaterThan(1.02)
    expect(snappyMax).toBeLessThan(1.08)
    expect(springStepValue(0.92, 28, 1)).toBeCloseTo(1, 3)
    expect(springStepValue(0.72, 34, 1)).toBeCloseTo(1, 3)
  })

  test('Motion 弹簧预设：stiffness/damping/mass 齐全且阻尼为正', () => {
    for (const s of [SPRING_LAYOUT, SPRING_POP]) {
      expect(s.type).toBe('spring')
      expect(Number(s.stiffness)).toBeGreaterThan(100)
      expect(Number(s.damping)).toBeGreaterThan(0)
      expect(Number(s.mass)).toBeGreaterThan(0)
    }
  })

  test('按压松手采样：首值精确等于按下态、末值精确为 1、有克制的弹性超调', () => {
    const samples = pressReleaseScaleSamples(0.96)
    expect(samples[0]).toBe(0.96)
    expect(samples[samples.length - 1]).toBe(1)
    expect(Math.max(...samples)).toBeGreaterThan(1.0005)
    expect(Math.max(...samples)).toBeLessThan(1.04)
    expect(Math.min(...samples)).toBe(0.96)
  })

  test('按压弹簧参数（zeta=0.8, omega=68）快速压至 0.96 目标区间', () => {
    // 从 1 按向 0.95：进度达到 0.8 即 scale 到 0.96，需 37ms（旧 0.86/46 参数为 57ms，快 1.54×）。
    let reach80At = Infinity
    for (let ms = 0; ms <= 190; ms += 1) {
      const v = springProgressAt(0.8, 68, ms / 1000).progress
      if (v >= 0.8 && reach80At === Infinity) reach80At = ms
    }
    expect(reach80At).toBeLessThanOrEqual(40)
    expect(springProgressAt(0.8, 68, 0.19).progress).toBeCloseTo(1, 2)
  })

  test('松手弹簧参数（zeta=0.34, omega=54）提供可感回弹峰值且不超安全上限', () => {
    // 从按下态 0.95 松手回 1：超调目标为 1.004–1.03（约 0.8%–3% 回弹），肉眼可感但不夸张。
    let peak = 0
    for (let i = 0; i <= 280; i += 1) {
      const p = springProgressAt(0.34, 54, i / 1000).progress
      const scale = 0.95 + 0.05 * p
      peak = Math.max(peak, scale)
    }
    expect(peak).toBeGreaterThan(1.004)
    expect(peak).toBeLessThan(1.03)
  })
})
