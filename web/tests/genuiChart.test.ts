/**
 * web/tests/genuiChart.test.ts — 生成式界面图表的几何回归。
 *
 * 为什么值得测：坐标算错在页面上只表现为「柱子贴顶」「线冲出去」或「整图空白」，
 * 肉眼很难定位是数据、schema 还是几何。这几个函数是纯算术，能直接断言。
 *
 * 只测纯函数，不拉 React（与 chatTurns / genuiSegments 同一纪律）。
 */
import { describe, expect, test } from 'bun:test'
import {
  LINE_VIEW,
  MAX_AXIS_LABELS,
  axisLabelStep,
  barColumns,
  formatValue,
  lineGeometry,
  normalizePoints,
  visibleAxisIndexes,
} from '../src/genui/chartGeometry.ts'

describe('normalizePoints', () => {
  test('长度不齐时取长的一边，缺的一侧补空而不是裁掉', () => {
    expect(normalizePoints(['a', 'b', 'c'], [1, 2]).map((p) => p.value)).toEqual([1, 2, null])
    expect(normalizePoints(['a'], [1, 2]).map((p) => p.label)).toEqual(['a', '2'])
  })

  test('带装饰的字符串能解析；无法解析的是 null 不是 0', () => {
    const pts = normalizePoints(['a', 'b', 'c', 'd'], ['1,234', '12%', '3.5', 'n/a'])
    expect(pts.map((p) => p.value)).toEqual([1234, 12, 3.5, null])
  })
})

describe('barColumns', () => {
  test('0 基准：10 的柱子是 5 的两倍高', () => {
    const cols = barColumns(normalizePoints(['a', 'b'], [10, 5]))
    expect(cols[0]!.pct).toBe(100)
    expect(cols[1]!.pct).toBe(50)
  })

  test('负值与空值画成 0 高度，但数值本身保留', () => {
    const cols = barColumns(normalizePoints(['a', 'b', 'c'], [-5, null as unknown as number, 10]))
    expect(cols.map((c) => c.pct)).toEqual([0, 0, 100])
    expect(cols[0]!.value).toBe(-5)
  })

  test('全 0 / 全负不产生 NaN', () => {
    for (const cols of [barColumns(normalizePoints(['a'], [0])), barColumns(normalizePoints(['a'], [-3]))]) {
      expect(Number.isFinite(cols[0]!.pct)).toBe(true)
      expect(cols[0]!.pct).toBe(0)
    }
  })
})

describe('lineGeometry', () => {
  test('纵向铺满数据自身区间：最小在底、最大在顶', () => {
    const geo = lineGeometry(normalizePoints(['a', 'b'], [100, 110]))
    expect(geo.min).toBe(100)
    expect(geo.max).toBe(110)
    const ys = geo.path.match(/(-?[\d.]+) (-?[\d.]+)/g)!.map((s) => Number(s.split(' ')[1]))
    expect(Math.min(...ys)).toBe(LINE_VIEW.top)
    expect(Math.max(...ys)).toBe(LINE_VIEW.bottom)
  })

  test('全部相等时不出 NaN，也不塌成零高', () => {
    const geo = lineGeometry(normalizePoints(['a', 'b'], [7, 7]))
    expect(geo.path).not.toContain('NaN')
    const ys = geo.path.match(/(?:M|L) [\d.-]+ ([\d.-]+)/g)!.map((s) => Number(s.split(' ')[2]))
    expect(ys.every((y) => Number.isFinite(y))).toBe(true)
  })

  test('单点画一条贯穿的水平线，而不是空路径', () => {
    const geo = lineGeometry(normalizePoints(['a'], [42]))
    expect(geo.path.startsWith('M ')).toBe(true)
    expect(geo.path).toContain('L ')
  })

  test('全空返回空路径，调用方据此画占位', () => {
    const geo = lineGeometry(normalizePoints(['a', 'b'], [null as unknown as number, null as unknown as number]))
    expect(geo.path).toBe('')
    expect(geo.min).toBeNull()
  })

  test('缺值跳过且两侧相连，路径里不出现 NaN', () => {
    const geo = lineGeometry(normalizePoints(['a', 'b', 'c'], [1, null as unknown as number, 3]))
    expect(geo.path).not.toContain('NaN')
    expect(geo.areaPath).not.toContain('NaN')
  })
})

describe('轴标签抽稀', () => {
  test('不超过上限全显示', () => {
    for (let n = 0; n <= MAX_AXIS_LABELS; n++) {
      expect(visibleAxisIndexes(n)).toHaveLength(n)
    }
  })

  test('超过上限按步长抽稀，首个必显示且不超上限', () => {
    for (const n of [9, 12, 31, 60]) {
      const idx = visibleAxisIndexes(n)
      expect(idx[0]).toBe(0)
      expect(idx.length).toBeLessThanOrEqual(MAX_AXIS_LABELS)
      expect(Math.max(...idx)).toBeLessThan(n)
    }
    expect(axisLabelStep(60)).toBeGreaterThan(1)
  })
})

describe('formatValue', () => {
  test('整数带千分位，小数留一位，负数保留符号', () => {
    expect(formatValue(1234)).toBe('1,234')
    expect(formatValue(3.46)).toBe('3.5')
    expect(formatValue(-1234)).toBe('-1,234')
    expect(formatValue(0)).toBe('0')
  })
})
