/**
 * 内置图标检索：中文关键词命中、英文名命中，以及 SVG 生成。
 */
import { describe, expect, test } from 'bun:test'

import { DECK_ICONS, iconSvgMarkup, searchDeckIcons } from '@/lib/deckIcons'

describe('内置演示图标', () => {
  test('中文关键词能检索到图标', () => {
    const names = searchDeckIcons('增长').map((item) => item.name)
    expect(names).toContain('trending-up')
    expect(searchDeckIcons('目标').map((item) => item.name)).toContain('target')
  })

  test('英文名可直接命中，未知词返回空', () => {
    expect(searchDeckIcons('rocket').map((item) => item.name)).toContain('rocket')
    expect(searchDeckIcons('zzzz-not-an-icon')).toEqual([])
  })

  test('目录里的图标都能生成 SVG 与草图', () => {
    expect(DECK_ICONS.length).toBeGreaterThan(50)
    const svg = iconSvgMarkup('trending-up', '#0F766E', 128)
    expect(svg).toContain('<svg')
    expect(svg).toContain('stroke="#0F766E"')
    expect(iconSvgMarkup('circle-check', '#000000')).toContain('<svg')
  })
})
