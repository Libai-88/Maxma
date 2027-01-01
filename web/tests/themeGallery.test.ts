import { describe, expect, test } from 'bun:test'
import {
  buildThemeCommands,
  filterThemeFamilies,
  nextFamilyTheme,
  pickRandomTheme,
} from '../src/lib/themeGallery.ts'
import { isThemeId, THEME_FAMILIES } from '../src/lib/theme.ts'

describe('主题画廊逻辑', () => {
  test('风格筛选保留所有主题，且不改原数组', () => {
    const all = filterThemeFamilies('all')
    expect(all).toHaveLength(11)
    expect(all).not.toBe(THEME_FAMILIES)
    expect(filterThemeFamilies('youth').map((f) => f.id)).toEqual(['catppuccin', 'rosepine', 'ayu', 'vitesse'])
    expect(filterThemeFamilies('classic')).toHaveLength(7)
  })

  test('Alt+T 顺序换肤：保留明暗、在末尾回绕且不重复自身', () => {
    expect(nextFamilyTheme('graphite-light')).toBe('letterpress-light')
    expect(nextFamilyTheme('letterpress-light')).toBe('catppuccin-light')
    expect(nextFamilyTheme('vitesse-dark')).toBe('flexoki-dark')
    expect(nextFamilyTheme('camellia-dark')).toBe('graphite-dark')
  })

  test('随机灵感：绝不抽中当前家族、保留明暗、处理随机数边界', () => {
    for (const current of ['graphite-dark', 'rosepine-light'] as const) {
      for (const r of [0, 0.13, 0.5, 0.999999, -0.2, 1.5]) {
        const next = pickRandomTheme(current, () => r)
        expect(isThemeId(next)).toBe(true)
        expect(next.endsWith(current.endsWith('-dark') ? '-dark' : '-light')).toBe(true)
        expect(next.slice(0, next.lastIndexOf('-'))).not.toBe(current.slice(0, current.lastIndexOf('-')))
      }
    }
  })

  test('命令面板可按中英文、风格和明暗找到唯一主题命令', () => {
    const commands = buildThemeCommands()
    expect(commands).toHaveLength(22)
    expect(new Set(commands.map((c) => c.id)).size).toBe(commands.length)
    expect(new Set(commands.map((c) => c.theme)).size).toBe(commands.length)
    const match = (q: string) => {
      const needle = q.toLowerCase()
      return commands.filter((c) => `${c.label} ${c.hint} ${c.group}`.toLowerCase().includes(needle))
    }
    expect(match('猫咖奶泡').some((c) => c.theme === 'catppuccin-light')).toBe(true)
    expect(match('Catppuccin').some((c) => c.theme === 'catppuccin-dark')).toBe(true)
    expect(match('森屿留白').some((c) => c.theme === 'vitesse-dark')).toBe(true)
    expect(match('雾玫瑰（深色）').some((c) => c.theme === 'rosepine-dark')).toBe(true)
    expect(match('蓝墨信笺（浅色）').some((c) => c.theme === 'letterpress-light')).toBe(true)
    expect(match('焦糖午后').every((c) => c.theme.startsWith('ayu-'))).toBe(true)
  })
})
