import { describe, expect, test } from 'bun:test'

import {
  DEFAULT_PANE_ORDER,
  clampFloatingRect,
  clampSplitRatio,
  defaultFloatingRect,
  normalizePaneOrder,
  normalizeSplitLayouts,
  reorderPaneOrder,
  snapSplitRatio,
  snapWorkbenchWidth,
} from '../src/lib/windowLayout.ts'

describe('窗口布局模型', () => {
  test('分栏比例夹紧与吸附点', () => {
    expect(clampSplitRatio('files', 5)).toBe(18)
    expect(clampSplitRatio('files', 99)).toBe(82)
    expect(snapSplitRatio('files', 40)).toBe(38)
    expect(snapSplitRatio('files', 55)).toBe(55)
    expect(snapSplitRatio('commands', 75)).toBe(72)
  })

  test('分栏布局缺省值与非法模式归一化', () => {
    const layouts = normalizeSplitLayouts({ files: { mode: 'secondary', ratio: 50 }, commands: { mode: 'bogus', ratio: 'x' } })
    expect(layouts.files).toEqual({ mode: 'secondary', ratio: 50 })
    expect(layouts.changes).toEqual({ mode: 'split', ratio: 36 })
    expect(layouts.commands).toEqual({ mode: 'split', ratio: 36 })
  })

  test('面板顺序补全全部 tab、去重，移动重排不丢项', () => {
    const order = normalizePaneOrder(['browser', 'files', 'files', 'bad'])
    expect(order.slice(0, 2)).toEqual(['browser', 'files'])
    expect(new Set(order).size).toBe(DEFAULT_PANE_ORDER.length)
    const moved = reorderPaneOrder(order, 'files', 'browser')
    expect(moved.indexOf('files')).toBeLessThan(moved.indexOf('browser'))
    expect(moved).toHaveLength(order.length)
  })

  test('工作台宽度吸附与浮窗矩形保持在视口内', () => {
    expect(snapWorkbenchWidth(384)).toBe(380)
    expect(snapWorkbenchWidth(500)).toBe(500)
    expect(snapWorkbenchWidth(685)).toBe(680)
    const viewport = { width: 1280, height: 800 }
    const fallback = defaultFloatingRect(viewport)
    expect(fallback.width).toBeGreaterThanOrEqual(360)
    expect(fallback.x).toBeGreaterThanOrEqual(8)
    expect(fallback.x + fallback.width).toBeLessThanOrEqual(viewport.width - 8)
    const clamped = clampFloatingRect({ x: -100, y: 2000, width: 5000, height: 10 }, viewport)
    expect(clamped.x).toBe(8)
    expect(clamped.y).toBe(viewport.height - clamped.height - 8)
    expect(clamped.width).toBeLessThanOrEqual(viewport.width - 16)
    expect(clamped.height).toBeGreaterThanOrEqual(260)
  })
})
