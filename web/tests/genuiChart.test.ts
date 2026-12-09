/**
 * web/tests/genuiChart.test.ts — 生成式界面图表的几何回归。
 *
 * 为什么值得测：坐标算错在页面上只表现为「柱子贴顶」「线冲出去」或「整图空白」，
 * 肉眼很难定位是数据、schema 还是几何。这几个函数是纯算术，能直接断言。
 *
 * ## 为什么测的是 configPoints 而不是 normalizePoints
 *
 * 第一版的取数口径是 `Chart(labels, values)` 两列并存，真机跑出来模型写的是
 * recharts 形状（`data` 是对象数组 + `xKey` + `series`）。组件改成吃那个形状之后，
 * 取数就落在 configPoints 上——它现在是「模型输出 → 点列」的唯一一道关，
 * 错在这里的表现也是空白图。
 *
 * 只测纯函数，不拉 React（与 chatTurns / genuiSegments 同一纪律）。
 */
import { describe, expect, test } from 'bun:test'
import {
  LINE_VIEW,
  MAX_AXIS_LABELS,
  axisLabelStep,
  barColumns,
  coerceNumber,
  configPoints,
  formatValue,
  lineGeometry,
  resolveChartConfig,
  valueKeyOf,
  visibleAxisIndexes,
  type ChartPoint,
} from '../src/genui/chartGeometry.ts'

const P = (label: string, value: number | null): ChartPoint => ({ label, value })

describe('configPoints', () => {
  test('按 xKey 取标签、按 series.key 取值', () => {
    const pts = configPoints({
      data: [
        { week: '第一周', value: 12 },
        { week: '第二周', value: 18 },
      ],
      xKey: 'week',
      series: [{ key: 'value' }],
    })
    expect(pts).toEqual([P('第一周', 12), P('第二周', 18)])
  })

  test('该行缺 xKey 字段时用序号兜底，不整行丢掉', () => {
    const pts = configPoints({
      data: [{ value: 5 }, { week: '第二周', value: 7 }],
      xKey: 'week',
      series: [{ key: 'value' }],
    })
    expect(pts.map((p) => p.label)).toEqual(['1', '第二周'])
    expect(pts.map((p) => p.value)).toEqual([5, 7])
  })

  test('带装饰的数值能解析；解析不了的保持 null，不当 0', () => {
    const pts = configPoints({
      data: [
        { m: 'a', v: '1,234' },
        { m: 'b', v: '12%' },
        { m: 'c', v: 'n/a' },
        { m: 'd' },
      ],
      xKey: 'm',
      series: [{ key: 'v' }],
    })
    expect(pts.map((p) => p.value)).toEqual([1234, 12, null, null])
  })

  test('data 不是数组 / series 为空时返回空点列，不抛', () => {
    const bad = { data: null, xKey: 'm', series: [{ key: 'v' }] } as unknown as Parameters<typeof configPoints>[0]
    expect(configPoints(bad)).toEqual([])
    const noSeries = { data: [{ m: 'a', v: 1 }], xKey: 'm', series: [] } as Parameters<typeof configPoints>[0]
    expect(configPoints(noSeries).map((p) => p.value)).toEqual([null])
  })
})

describe('coerceNumber', () => {
  test('布尔值/null/对象不当数值', () => {
    expect(coerceNumber(true)).toBeNull()
    expect(coerceNumber(null)).toBeNull()
    expect(coerceNumber({})).toBeNull()
  })

  test('数字与带装饰字符串', () => {
    expect(coerceNumber(1.5)).toBe(1.5)
    expect(coerceNumber(' 3.5 ')).toBe(3.5)
    expect(coerceNumber('¥88')).toBe(88)
  })
})

describe('barColumns', () => {
  test('0 基准：10 的柱子是 5 的两倍高', () => {
    const cols = barColumns([P('a', 10), P('b', 5)])
    expect(cols[0]!.pct).toBe(100)
    expect(cols[1]!.pct).toBe(50)
  })

  test('负值与空值画成 0 高度，但数值本身保留', () => {
    const cols = barColumns([P('a', -5), P('b', null), P('c', 10)])
    expect(cols.map((c) => c.pct)).toEqual([0, 0, 100])
    expect(cols[0]!.value).toBe(-5)
  })

  test('全 0 / 全负不产生 NaN', () => {
    for (const cols of [barColumns([P('a', 0)]), barColumns([P('a', -3)])]) {
      expect(Number.isFinite(cols[0]!.pct)).toBe(true)
      expect(cols[0]!.pct).toBe(0)
    }
  })
})

describe('lineGeometry', () => {
  test('纵向铺满数据自身区间：最小在底、最大在顶', () => {
    const geo = lineGeometry([P('a', 100), P('b', 110)])
    expect(geo.min).toBe(100)
    expect(geo.max).toBe(110)
    const ys = geo.path.match(/(?:M|L) [\d.-]+ ([\d.-]+)/g)!.map((s) => Number(s.split(' ')[2]))
    expect(Math.min(...ys)).toBe(LINE_VIEW.top)
    expect(Math.max(...ys)).toBe(LINE_VIEW.bottom)
  })

  test('全部相等时不出 NaN，也不塌成零高', () => {
    const geo = lineGeometry([P('a', 7), P('b', 7)])
    expect(geo.path).not.toContain('NaN')
    const ys = geo.path.match(/(?:M|L) [\d.-]+ ([\d.-]+)/g)!.map((s) => Number(s.split(' ')[2]))
    expect(ys.every((y) => Number.isFinite(y))).toBe(true)
  })

  test('单点画一条贯穿的水平线，而不是空路径', () => {
    const geo = lineGeometry([P('a', 42)])
    expect(geo.path.startsWith('M ')).toBe(true)
    expect(geo.path).toContain('L ')
  })

  test('全空返回空路径，调用方据此画占位', () => {
    const geo = lineGeometry([P('a', null), P('b', null)])
    expect(geo.path).toBe('')
    expect(geo.min).toBeNull()
  })

  test('缺值跳过且两侧相连，路径里不出现 NaN', () => {
    const geo = lineGeometry([P('a', 1), P('b', null), P('c', 3)])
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
describe('resolveChartConfig', () => {
  const data = [{ w: 'a', v: 1 }]

  test('对象字面量写法（config 包一层）直接透传', () => {
    expect(resolveChartConfig({ config: { data, xKey: 'w', yKey: 'v' } })).toEqual({ data, xKey: 'w', yKey: 'v' })
  })

  test('具名参数写法（扁平字段）合成 config', () => {
    expect(resolveChartConfig({ title: 't', data, xKey: 'w', yKey: 'v' })).toEqual({
      title: 't',
      data,
      xKey: 'w',
      yKey: 'v',
      series: undefined,
    })
  })

  test('两种都没给足（缺 data 或 xKey）返回 null，调用方据此不渲染', () => {
    expect(resolveChartConfig({})).toBeNull()
    expect(resolveChartConfig({ data, xKey: '' })).toBeNull()
    expect(resolveChartConfig({ config: { data: [], xKey: 'w' } })).toEqual({ data: [], xKey: 'w' })
  })
})

describe('valueKeyOf', () => {
  test('yKey 优先于 series[0].key；都缺返回 undefined', () => {
    expect(valueKeyOf({ data: [], xKey: 'w', yKey: 'v', series: [{ key: 'other' }] })).toBe('v')
    expect(valueKeyOf({ data: [], xKey: 'w', series: [{ key: 'other' }] })).toBe('other')
    expect(valueKeyOf({ data: [], xKey: 'w' })).toBeUndefined()
  })
})
