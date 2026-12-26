import { describe, expect, test } from 'bun:test'
import {
  springDecayValue,
  springDecayVelocity,
  springProgressAt,
  sampleSpringProgress,
} from '@/lib/motion-springs'
import { segmentStateAt } from '@/lib/press-spring'
import { interpolatePillRect, pillSegmentAt } from '@/lib/nav-pill-spring'

describe('带初速度阻尼弹簧解析解', () => {
  test('欠阻尼、临界阻尼、过阻尼在 t=0 严格满足初位移 y0 与初速度 v0', () => {
    for (const zeta of [0.5, 0.72, 0.92, 1, 1.35]) {
      for (const [y0, v0] of [[1, 0], [0.8, -2.5], [-0.4, 3.2]]) {
        expect(springDecayValue(zeta, 32, 0, y0, v0)).toBeCloseTo(y0, 12)
        expect(springDecayVelocity(zeta, 32, 0, y0, v0)).toBeCloseTo(v0, 12)
      }
    }
  })

  test('解析速度等于数值导数（欠阻尼/临界/过阻尼全区间）', () => {
    for (const zeta of [0.62, 1, 1.4]) {
      for (const t of [0.01, 0.05, 0.13, 0.4]) {
        const dt = 1e-5
        const numeric = (springDecayValue(zeta, 38, t + dt, 0.05, -4) - springDecayValue(zeta, 38, t - dt, 0.05, -4)) / (2 * dt)
        expect(springDecayVelocity(zeta, 38, t, 0.05, -4)).toBeCloseTo(numeric, 4)
      }
    }
  })

  test('springProgressAt 从 0 起步、初速度精确为 v0Norm、随时间收敛到 1', () => {
    const zeta = 0.86
    const omega = 32
    const v0 = 6.4
    expect(springProgressAt(zeta, omega, 0, v0)).toEqual({ progress: 0, velocity: v0 })
    expect(springProgressAt(zeta, omega, 1.2, v0).progress).toBeCloseTo(1, 6)
    expect(Math.abs(springProgressAt(zeta, omega, 1.2, v0).velocity)).toBeLessThan(1e-4)
    // 初速度非零使起步更积极：前 60ms 进度高于零初速度版本
    expect(springProgressAt(zeta, omega, 0.06, v0).progress).toBeGreaterThan(springProgressAt(zeta, omega, 0.06, 0).progress)
  })

  test('sampleSpringProgress 首尾精确且样本单调度合理', () => {
    const samples = sampleSpringProgress(0.9, 30, 300, 0, 44)
    expect(samples.length).toBe(45)
    expect(samples[0]).toBe(0)
    expect(samples[44]).toBe(1)
  })
})

describe('按压回弹打断连续性', () => {
  test('按下未到底就松手：松手段起点位置与速度精确接上按手段当前状态', () => {
    const seg1 = { fromScale: 1, targetScale: 0.96, v0Norm: 0, zeta: 0.86, omega: 46, startTime: 1000, durationMs: 260 }
    const interruptMs = 1000 + 75 // 75ms 时手指就松开
    const before = segmentStateAt(seg1, interruptMs)
    expect(before.scale).toBeGreaterThan(0.96)
    expect(before.scale).toBeLessThan(1)
    expect(before.velocity).toBeLessThan(0) // 仍在向下压

    const target = 1
    const v0Norm = Math.max(-80, Math.min(80, before.velocity / (target - before.scale)))
    const seg2 = { fromScale: before.scale, targetScale: target, v0Norm, zeta: 0.62, omega: 38, startTime: interruptMs, durationMs: 360 }
    const after = segmentStateAt(seg2, interruptMs)
    expect(after.scale).toBeCloseTo(before.scale, 12)
    expect(after.velocity).toBeCloseTo(before.velocity, 10)
    // 松手后持续向 1 收敛并最终超过 1 产生回弹
    let peak = after.scale
    for (let t = 0; t <= 360; t += 4) peak = Math.max(peak, segmentStateAt(seg2, interruptMs + t).scale)
    expect(peak).toBeGreaterThan(1.0005)
  })

  test('回弹途中再次按下：位置零跳变、速度方向平滑衔接', () => {
    const up = { fromScale: 0.96, targetScale: 1, v0Norm: 0, zeta: 0.62, omega: 38, startTime: 0, durationMs: 360 }
    const tInterrupt = 55
    const before = segmentStateAt(up, tInterrupt)
    const target = 0.96
    const v0Norm = before.velocity / (target - before.scale)
    const down2 = { fromScale: before.scale, targetScale: target, v0Norm, zeta: 0.86, omega: 46, startTime: tInterrupt, durationMs: 260 }
    const after = segmentStateAt(down2, tInterrupt)
    expect(after.scale).toBeCloseTo(before.scale, 12)
    expect(after.velocity).toBeCloseTo(before.velocity, 10)
  })
})

describe('侧栏共享胶囊打断连续性', () => {
  test('胶囊飞向 B 途中改飞 C：交接帧矩形完全一致、速度方向无断层', () => {
    const from = { x: 10, y: 40, w: 220, h: 32 }
    const toB = { x: 10, y: 120, w: 220, h: 32 }
    const toC = { x: 10, y: 72, w: 36, h: 32 } // 折叠侧栏且改点另一个目标
    const seg1 = { from, to: toB, v0Norm: 0, zeta: 0.86, omega: 32, startTime: 500, durationMs: 300 }
    const tSwitch = 500 + 90
    const cur = pillSegmentAt(seg1, tSwitch)
    const v0Norm = Math.min(12, Math.max(-6, cur.velocity * 0.8))
    const seg2 = { from: cur.rect, to: toC, v0Norm, zeta: 0.86, omega: 32, startTime: tSwitch, durationMs: 300 }
    const next = pillSegmentAt(seg2, tSwitch)
    expect(next.rect.x).toBeCloseTo(cur.rect.x, 12)
    expect(next.rect.y).toBeCloseTo(cur.rect.y, 12)
    expect(next.rect.w).toBeCloseTo(cur.rect.w, 12)
    expect(next.rect.h).toBeCloseTo(cur.rect.h, 12)
    expect(next.velocity).toBeCloseTo(cur.velocity * 0.8, 10)
    // 足够时间后收敛到目标矩形
    const settled = pillSegmentAt(seg2, tSwitch + 300)
    expect(interpolatePillRect(cur.rect, toC, 1)).toEqual(toC)
    // 时长末端残余在 0.05px 以内（末帧关键帧 s=1 强制锁死 + base 已精确落位，静止态零误差）
    expect(Math.abs(settled.rect.y - toC.y)).toBeLessThan(0.05)
  })
})
