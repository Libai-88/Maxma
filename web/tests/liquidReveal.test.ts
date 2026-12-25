import { describe, expect, it } from 'bun:test'
import {
  LIQUID_REVEAL_SPEC,
  revealClipPath,
  revealDurationMs,
  revealFrameAt,
  springAt,
  type RevealKind,
} from '../src/lib/liquid-reveal'

const KINDS: RevealKind[] = ['orbToCompact', 'compactToFull', 'fullToCompact', 'fullToOrb']

/** 以 1ms 步长采样整段动画的缩放曲线 */
function scaleSeries(kind: RevealKind, reduced = false): number[] {
  const dur = revealDurationMs(kind, reduced)
  const out: number[] = []
  for (let t = 0; t <= dur; t++) out.push(revealFrameAt(t, kind, reduced).scale)
  return out
}

function localMaxima(xs: number[]): number[] {
  const peaks: number[] = []
  for (let i = 1; i < xs.length - 1; i++) {
    if (xs[i]! > xs[i - 1]! && xs[i]! >= xs[i + 1]!) peaks.push(xs[i]!)
  }
  return peaks
}

describe('液态灌注时间轴（DEC-03-R1）', () => {
  it('时长表固定且远短于旧三段秀：220/260/180/160ms，减动效 120ms', () => {
    expect(revealDurationMs('orbToCompact')).toBe(220)
    expect(revealDurationMs('compactToFull')).toBe(260)
    expect(revealDurationMs('fullToCompact')).toBe(180)
    expect(revealDurationMs('fullToOrb')).toBe(160)
    for (const k of KINDS) expect(revealDurationMs(k, true)).toBe(LIQUID_REVEAL_SPEC.reducedMs)
    // 旧契约是 960ms（正向）/720ms（反向）；新契约任何一档都不得超过 300ms
    for (const k of KINDS) expect(revealDurationMs(k)).toBeLessThanOrEqual(300)
  })

  it('缩放曲线有且只有一个过冲峰，幅度 ≤5%，绝不来回抖', () => {
    for (const k of KINDS) {
      const peaks = localMaxima(scaleSeries(k))
      expect(peaks.length).toBe(1)
      const peak = peaks[0]!
      expect(peak).toBeGreaterThan(1) // 确实过冲，不是干巴巴的 ease-out
      expect(peak).toBeLessThanOrEqual(1.05) // 但克制，不复刻旧版 ±18px 双抖
    }
  })

  it('位移恒为零：帧结构里没有 x/y/translate，clip-path 也不含位移', () => {
    for (const k of KINDS) {
      for (const t of [0, 40, 120, revealDurationMs(k)]) {
        const frame = revealFrameAt(t, k)
        const f = frame as unknown as Record<string, unknown>
        expect('x' in f).toBe(false)
        expect('y' in f).toBe(false)
        expect('shake' in f).toBe(false)
        expect(revealClipPath(frame)).not.toMatch(/translate|NaN|Infinity/)
      }
    }
  })

  it('圆角膜从 14%/22% 与 28px 起步，结束严格贴满且圆角收到 0（不留 12px 缺口）', () => {
    const f0 = revealFrameAt(0, 'compactToFull')
    expect(f0.opacity).toBe(0)
    expect(f0.scale).toBeCloseTo(LIQUID_REVEAL_SPEC.scaleFrom, 6)
    expect(f0.insetX).toBeCloseTo(0.14, 6)
    expect(f0.insetY).toBeCloseTo(0.22, 6)
    expect(f0.radiusPx).toBeCloseTo(28, 6)

    const end = revealFrameAt(revealDurationMs('compactToFull'), 'compactToFull')
    expect(end.done).toBe(true)
    expect(end.opacity).toBe(1)
    expect(end.scale).toBe(1)
    expect(end.insetX).toBe(0)
    expect(end.insetY).toBe(0)
    expect(end.radiusPx).toBeCloseTo(LIQUID_REVEAL_SPEC.radiusToPx, 6)
  })

  it('透明度单调不减，且在 55% 进度前就满亮（不做半透明陪跑）', () => {
    for (const k of KINDS) {
      const dur = revealDurationMs(k)
      let prev = -1
      for (let t = 0; t <= dur; t++) {
        const o = revealFrameAt(t, k).opacity
        expect(o).toBeGreaterThanOrEqual(prev)
        expect(o).toBeLessThanOrEqual(1)
        prev = o
      }
      expect(revealFrameAt(Math.round(dur * LIQUID_REVEAL_SPEC.opacityShare), k).opacity).toBe(1)
    }
  })

  it('相邻帧无跳变：1ms 步长下位置与圆角的最大单步变化都在人眼阈内', () => {
    for (const k of KINDS) {
      const dur = revealDurationMs(k)
      let maxInsetStep = 0
      let maxRadiusStep = 0
      let maxOpacityStep = 0
      let prev = revealFrameAt(0, k)
      for (let t = 1; t <= dur; t++) {
        const f = revealFrameAt(t, k)
        maxInsetStep = Math.max(maxInsetStep, Math.abs(f.insetY - prev.insetY))
        maxRadiusStep = Math.max(maxRadiusStep, Math.abs(f.radiusPx - prev.radiusPx))
        maxOpacityStep = Math.max(maxOpacityStep, Math.abs(f.opacity - prev.opacity))
        prev = f
      }
      // 一帧 1ms 内 inset 变化不到 1.5% 视口高度、圆角不到 0.9px、透明度不到 0.12
      expect(maxInsetStep).toBeLessThan(0.015)
      expect(maxRadiusStep).toBeLessThan(0.9)
      expect(maxOpacityStep).toBeLessThan(0.12)
    }
  })

  it('减动效模式只淡入：无缩放、无展开、120ms 内结束', () => {
    for (const k of KINDS) {
      const peaks = localMaxima(scaleSeries(k, true))
      expect(peaks.length).toBe(0)
      const mid = revealFrameAt(60, k, true)
      expect(mid.scale).toBe(1)
      expect(mid.insetX).toBe(0)
      expect(mid.insetY).toBe(0)
      expect(mid.radiusPx).toBe(LIQUID_REVEAL_SPEC.radiusToPx)
      expect(mid.opacity).toBeGreaterThan(0)
      expect(mid.opacity).toBeLessThan(1)
      expect(revealFrameAt(120, k, true).done).toBe(true)
    }
  })

  it('弹簧本体：s(0)=0、稳态 1、峰值落在 3%–6% 且无 NaN', () => {
    expect(springAt(0)).toBe(0)
    expect(springAt(3)).toBeCloseTo(1, 6)
    let peak = 0
    for (let t = 0; t <= 1; t += 0.002) {
      const v = springAt(t)
      expect(Number.isFinite(v)).toBe(true)
      peak = Math.max(peak, v)
    }
    expect(peak).toBeGreaterThan(1.03)
    expect(peak).toBeLessThan(1.06)
  })
})
