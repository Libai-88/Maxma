import { describe, expect, test } from 'bun:test'
import { SPRING_LAYOUT, SPRING_POP, springStepValue } from '../src/lib/motion-springs'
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
})
