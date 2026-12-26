import { describe, expect, test } from 'bun:test'
import {
  CONTENT_OPACITY_FROM,
  CONTENT_OPACITY_SHARE,
  CONTENT_SCALE_FROM,
  DEFAULT_MORPH_MS,
  contentOpacityAt,
  buildStageMorphSpec,
  morphStageFrameAt,
  morphContentTiming,
  resolveMorphDuration,
  easeMorphLiquid,
  easeMorphQuint,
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

describe('固定舞台等比缩放形变（v2.8.31）', () => {
  test('orb→compact 展开：舞台宽度恒为 420，缩放始终 ≤1（无纹理上采样发糊），终点精确归位', () => {
    const spec = buildStageMorphSpec({
      fromMode: 'orb', toMode: 'compact', durationMs: 200,
      fromScreen: { x: 100, y: 200, width: 72, height: 72 },
      toScreen: { x: 0, y: 0, width: 420, height: 680 },
    })
    expect(spec.stageWidth).toBe(420)
    expect(spec.stageHeight).toBe(680)
    expect(spec.collapsing).toBe(false)
    for (let ms = 0; ms <= 200; ms += 5) {
      const f = morphStageFrameAt(ms, spec)
      expect(f.scale).toBeGreaterThan(0)
      expect(f.scale).toBeLessThanOrEqual(1)
      expect(f.opacity).toBeGreaterThanOrEqual(0.78)
      expect(f.opacity).toBeLessThanOrEqual(1)
    }
    expect(morphStageFrameAt(0, spec).scale).toBeCloseTo(72 / 680, 6)
    expect(morphStageFrameAt(200, spec)).toEqual({ scale: 1, x: 0, y: 0, opacity: 1 })
  })

  test('full→compact 收回：缩放全程 ≤1，中断起点与真实屏幕矩形一致', () => {
    const spec = buildStageMorphSpec({
      fromMode: 'full', toMode: 'compact', durationMs: 200,
      fromScreen: { x: 0, y: 0, width: 1920, height: 1040 },
      toScreen: { x: 600, y: 200, width: 420, height: 680 },
    })
    expect(morphStageFrameAt(0, spec).scale).toBe(1)
    for (let ms = 0; ms <= 200; ms += 8) {
      expect(morphStageFrameAt(ms, spec).scale).toBeLessThanOrEqual(1)
    }
    expect(morphStageFrameAt(999, spec)).toEqual({ scale: 1, x: 0, y: 0, opacity: 1 })
  })

  test('收球折叠：舞台保留当前面板尺寸不挤碎文字，后段淡出且终态严格归 1', () => {
    const spec = buildStageMorphSpec({
      fromMode: 'compact', toMode: 'orb', durationMs: 180,
      fromScreen: { x: 50, y: 50, width: 420, height: 680 },
      toScreen: { x: 200, y: 300, width: 72, height: 72 },
    })
    expect(spec.collapsing).toBe(true)
    expect(spec.stageWidth).toBe(420)
    expect(morphStageFrameAt(0, spec).opacity).toBe(1)
    expect(morphStageFrameAt(70, spec).opacity).toBeCloseTo(1, 6)
    expect(morphStageFrameAt(135, spec).opacity).toBeCloseTo(0.4, 6)
    expect(morphStageFrameAt(180, spec)).toEqual({ scale: 1, x: 0, y: 0, opacity: 1 })
  })

  test('窗口弹簧曲线：零初速平滑起步、轻回弹有界、临界阻尼无过冲，端点精确 0/1', () => {
    expect(easeMorphLiquid(0)).toBe(0)
    expect(easeMorphLiquid(1)).toBe(1)
    expect(easeMorphQuint(0)).toBe(0)
    expect(easeMorphQuint(1)).toBe(1)
    // 起步前 5% 时间的位移很小（零初速），不再像旧曲线 5% 冲掉 20% 行程
    expect(easeMorphLiquid(0.05)).toBeLessThan(0.06)
    expect(easeMorphQuint(0.05)).toBeLessThan(0.06)
    // ζ=1 临界阻尼分支绝不能产出 NaN（wd=0 除零防线）
    for (let i = 0; i <= 20; i += 1) expect(Number.isFinite(easeMorphQuint(i / 20))).toBe(true)
    let peakLiquid = 0
    let prevQ = -1
    for (let i = 0; i <= 200; i += 1) {
      const t = i / 200
      peakLiquid = Math.max(peakLiquid, easeMorphLiquid(t))
      const q = easeMorphQuint(t)
      expect(q).toBeGreaterThanOrEqual(prevQ)
      expect(q).toBeLessThanOrEqual(1)
      prevQ = q
    }
    expect(peakLiquid).toBeGreaterThan(1.004)
    expect(peakLiquid).toBeLessThan(1.012)
  })

  test('减动效：时长归零，任意时刻直接给无缩放的归位帧', () => {
    const spec = buildStageMorphSpec({
      toMode: 'full', durationMs: 240,
      fromScreen: { x: 0, y: 0, width: 72, height: 72 },
      toScreen: { x: 0, y: 0, width: 1920, height: 1040 },
    }, true)
    expect(spec.durationMs).toBe(0)
    expect(morphStageFrameAt(10, spec)).toEqual({ scale: 1, x: 0, y: 0, opacity: 1 })
  })
})
