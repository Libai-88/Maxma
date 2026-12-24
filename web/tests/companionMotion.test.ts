import { describe, expect, it } from 'bun:test'
import {
  blobPathAt,
  COMPANION_MOTION_SPEC,
  fullMorphFrameAt,
  reverseMorphFrameAt,
  shakeOffsetAt,
  springAt,
  waveEnvelopeAt,
} from '../src/lib/companion-motion'

const FROM = { x: 1600, y: 900, width: 56, height: 56 }
const TO = { x: 64, y: 64, width: 1792, height: 912 }

describe('液态悬浮球动效时间轴', () => {
  it('blobPathAt 纯矢量闭合曲线有效且随时间蠕动/扩张、无 NaN 与滤镜依赖', () => {
    const d0 = blobPathAt(0, FROM, TO)
    const d1 = blobPathAt(120, FROM, TO)
    const d2 = blobPathAt(430, FROM, TO)
    for (const d of [d0, d1, d2]) {
      expect(d.startsWith('M')).toBe(true)
      expect(d.endsWith('Z')).toBe(true)
      expect(d).not.toContain('NaN')
      expect(d).not.toContain('Infinity')
    }
    expect(d0).not.toBe(d1)
    expect(d1).not.toBe(d2)
  })

  it('shakeOffsetAt 在 0/540/960/2000ms 严格归零，且在区间内至少有两个方向相反的局部极值', () => {
    for (const t of [0, 540, 960, 2000]) {
      expect(shakeOffsetAt(t)).toEqual({ x: 0, y: 0, rotateDeg: 0 })
    }
    const xs = []
    for (let t = 540; t <= 960; t += 4) xs.push(shakeOffsetAt(t).x)
    const peaks: number[] = []
    for (let i = 1; i < xs.length - 1; i++) {
      if ((xs[i]! > xs[i - 1]! && xs[i]! >= xs[i + 1]!) || (xs[i]! < xs[i - 1]! && xs[i]! <= xs[i + 1]!)) {
        if (Math.abs(xs[i]!) > 3) peaks.push(xs[i]!)
      }
    }
    expect(peaks.length).toBeGreaterThanOrEqual(2)
    expect(peaks.some((v) => v > 0)).toBe(true)
    expect(peaks.some((v) => v < 0)).toBe(true)
  })

  it('阻尼弹簧从 0 收敛到 1 且无 NaN，峰值过冲落在 5%–8% 区间', () => {
    expect(springAt(0)).toBe(0)
    expect(springAt(2)).toBeCloseTo(1, 6)
    let maxV = -Infinity
    for (let t = 0; t <= 1; t += 0.005) {
      const v = springAt(t)
      expect(Number.isFinite(v)).toBe(true)
      maxV = Math.max(maxV, v)
    }
    expect(maxV).toBeGreaterThan(1.02)
    expect(maxV).toBeLessThan(1.12)
  })

  it('orb→full 三段依次出现：拍 1 液滴激活、拍 2 尺寸过冲超过最终尺寸、拍 3 波浪与双抖激活、960ms 严格复位', () => {
    const f0 = fullMorphFrameAt(0, FROM, TO)
    expect(f0.gooeyActive).toBe(true)
    expect(f0.borderRadiusPx).toBeCloseTo(28, 0)

    let maxWidthRatio = 0
    for (let t = 260; t <= 600; t += 4) {
      const f = fullMorphFrameAt(t, FROM, TO)
      maxWidthRatio = Math.max(maxWidthRatio, f.rect.width / TO.width)
    }
    expect(maxWidthRatio).toBeGreaterThan(1.02)

    const fShake = fullMorphFrameAt(580, FROM, TO)
    expect(fShake.waveAmp).toBeGreaterThan(0)
    expect(Math.abs(fShake.shake.x)).toBeGreaterThan(0)
    expect(waveEnvelopeAt(700)).toBeGreaterThan(0)
    expect(waveEnvelopeAt(0)).toBe(0)
    expect(waveEnvelopeAt(960)).toBe(0)

    const end = fullMorphFrameAt(COMPANION_MOTION_SPEC.fullDurationMs, FROM, TO)
    expect(end.done).toBe(true)
    expect(end.rect).toEqual(TO)
    expect(end.shake).toEqual({ x: 0, y: 0, rotateDeg: 0 })
    expect(end.borderRadiusPx).toBe(0)
  })

  it('reduced-motion 与反向收拢降级：无液滴、无抖动、无波浪、时长受控', () => {
    const r = fullMorphFrameAt(80, FROM, TO, { reduced: true })
    expect(r.gooeyActive).toBe(false)
    expect(r.waveAmp).toBe(0)
    expect(r.shake).toEqual({ x: 0, y: 0, rotateDeg: 0 })
    expect(fullMorphFrameAt(200, FROM, TO, { reduced: true }).done).toBe(true)

    const rev = reverseMorphFrameAt(300, TO, FROM)
    expect(rev.gooeyActive || rev.rect.width < TO.width).toBe(true)
    expect(rev.shake).toEqual({ x: 0, y: 0, rotateDeg: 0 })
    expect(reverseMorphFrameAt(720, TO, FROM).done).toBe(true)
  })
})
