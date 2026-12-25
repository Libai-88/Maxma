import { describe, expect, test } from 'bun:test'
import {
  buildThemeCommands,
  filterThemeFamilies,
  nextFamilyTheme,
  pickRandomTheme,
} from '../src/lib/themeGallery.ts'
import { isThemeId, THEME_FAMILIES } from '../src/lib/theme.ts'

describe('主题画廊逻辑', () => {
  test('风格筛选：all 返回十套且不改原数组，youth 恰好四套新潮主题', () => {
    const all = filterThemeFamilies('all')
    expect(all).toHaveLength(10)
    expect(all).not.toBe(THEME_FAMILIES)
    expect(filterThemeFamilies('youth').map((f) => f.id)).toEqual(['soda', 'sunset', 'peach', 'tide'])
    expect(filterThemeFamilies('classic')).toHaveLength(6)
  })

  test('Alt+T 顺序换肤：保留明暗、在末尾回绕且不重复自身', () => {
    expect(nextFamilyTheme('graphite-light')).toBe('soda-light')
    expect(nextFamilyTheme('tide-dark')).toBe('flexoki-dark')
    expect(nextFamilyTheme('camellia-dark')).toBe('graphite-dark')
  })

  test('随机灵感：绝不抽中当前家族、保留明暗、处理随机数边界', () => {
    for (const current of ['graphite-dark', 'peach-light'] as const) {
      for (const r of [0, 0.13, 0.5, 0.999999, -0.2, 1.5]) {
        const next = pickRandomTheme(current, () => r)
        expect(isThemeId(next)).toBe(true)
        expect(next.endsWith(current.endsWith('-dark') ? '-dark' : '-light')).toBe(true)
        expect(next.slice(0, next.lastIndexOf('-'))).not.toBe(current.slice(0, current.lastIndexOf('-')))
      }
    }
  })

  test('命令面板换肤命令：20 条唯一命令，中文/英文/风格标签/明暗都能被搜索命中', () => {
    const commands = buildThemeCommands()
    expect(commands).toHaveLength(20)
    expect(new Set(commands.map((c) => c.id)).size).toBe(20)
    expect(new Set(commands.map((c) => c.theme)).size).toBe(20)
    const match = (q: string) => {
      const needle = q.toLowerCase()
      return commands.filter((c) => `${c.label} ${c.hint} ${c.group}`.toLowerCase().includes(needle))
    }
    expect(match('薄荷苏打').some((c) => c.theme === 'soda-light')).toBe(true)
    expect(match('Mint Soda').some((c) => c.theme === 'soda-dark')).toBe(true)
    expect(match('极客夜机').some((c) => c.theme === 'tide-dark')).toBe(true)
    expect(match('蜜桃电波（深色）').some((c) => c.theme === 'peach-dark')).toBe(true)
    expect(match('落日橘子').every((c) => c.theme.startsWith('sunset-'))).toBe(true)
  })
})
