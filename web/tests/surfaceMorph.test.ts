import { describe, expect, test } from 'bun:test'
import {
  CONTENT_OPACITY_FROM,
  CONTENT_OPACITY_SHARE,
  CONTENT_SCALE_FROM,
  DEFAULT_MORPH_MS,
  contentOpacityAt,
  morphContentTiming,
  resolveMorphDuration,
} from '../src/lib/surface-morph'

describe('形态切换内容层时序（DEC-10）', () => {
  test('时长直接沿用主进程给的形变时长，非法值回落到默认值', () => {
    expect(resolveMorphDuration({ durationMs: 240 })).toBe(240)
    expect(resolveMorphDuration({ durationMs: 0 })).toBe(DEFAULT_MORPH_MS)
    expect(resolveMorphDuration({ durationMs: -30 })).toBe(DEFAULT_MORPH_MS)
    expect(resolveMorphDuration({ durationMs: Number.NaN })).toBe(DEFAULT_MORPH_MS)
    expect(resolveMorphDuration(null)).toBe(DEFAULT_MORPH_MS)
    // 主进程四向时长都在 180~240ms，夹紧区间不参与正常路径，只防脏数据。
    expect(resolveMorphDuration({ durationMs: 20 })).toBe(80)
    expect(resolveMorphDuration({ durationMs: 5000 })).toBe(600)
  })

  test('减动效模式不产生缩放、时长归零', () => {
    const t = morphContentTiming({ durationMs: 240 }, true)
    expect(t.durationMs).toBe(0)
    expect(t.scaleFrom).toBe(1)
    expect(t.opacityFrom).toBe(0.85)
  })

  test('常规模式：从 0.985 落到 1，从 0.35 提亮到 1', () => {
    const t = morphContentTiming({ durationMs: 240 })
    expect(t.durationMs).toBe(240)
    expect(t.scaleFrom).toBe(CONTENT_SCALE_FROM)
    expect(t.opacityFrom).toBe(CONTENT_OPACITY_FROM)
    expect(contentOpacityAt(0, t)).toBeCloseTo(CONTENT_OPACITY_FROM, 6)
    expect(contentOpacityAt(240 * CONTENT_OPACITY_SHARE, t)).toBe(1)
    expect(contentOpacityAt(240, t)).toBe(1)
    expect(contentOpacityAt(999, t)).toBe(1)
  })

  test('内容不透明度单调不减，且终值严格为 1（不留半透明残影）', () => {
    const t = morphContentTiming({ durationMs: 200 })
    let prev = -1
    for (let ms = 0; ms <= 260; ms += 4) {
      const v = contentOpacityAt(ms, t)
      expect(v).toBeGreaterThanOrEqual(prev)
      expect(v).toBeLessThanOrEqual(1)
      prev = v
    }
    expect(contentOpacityAt(200, t)).toBe(1)
  })
})
