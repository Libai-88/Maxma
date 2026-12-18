import { describe, expect, test } from 'bun:test'
import {
  getThemeFamily,
  getThemeMode,
  isThemeId,
  readStoredTheme,
  resolveStoredTheme,
  themeId,
  THEME_FAMILIES,
  THEME_FAMILY_IDS,
  THEME_STORAGE_KEY,
} from '../src/lib/theme.ts'

describe('theme ids', () => {
  test('恰好五套家族，每套都有浅色与深色', () => {
    expect(THEME_FAMILIES).toHaveLength(5)
    expect(THEME_FAMILY_IDS).toEqual(['flexoki', 'mono', 'everforest', 'kanagawa', 'camellia'])
    for (const family of THEME_FAMILIES) {
      expect(isThemeId(themeId(family.id, 'light'))).toBe(true)
      expect(isThemeId(themeId(family.id, 'dark'))).toBe(true)
      expect(getThemeFamily(themeId(family.id, 'dark'))).toBe(family.id)
      expect(getThemeMode(themeId(family.id, 'dark'))).toBe('dark')
    }
  })

  test('旧两态值不是新 ID，由读取层迁移', () => {
    expect(isThemeId('light')).toBe(false)
    expect(isThemeId('dark')).toBe(false)
    expect(isThemeId('flexoki-midnight')).toBe(false)
    expect(isThemeId(null)).toBe(false)
  })

  test('旧两态值与已停用家族保留明暗模式迁移', () => {
    expect(resolveStoredTheme('light')).toBe('flexoki-light')
    expect(resolveStoredTheme('dark')).toBe('flexoki-dark')
    expect(resolveStoredTheme('primrose-light')).toBe('camellia-light')
    expect(resolveStoredTheme('sakura-dark')).toBe('camellia-dark')
    expect(resolveStoredTheme('sweetcool-light')).toBe('camellia-light')
    expect(resolveStoredTheme('wisteria-dark')).toBe('kanagawa-dark')
    expect(resolveStoredTheme('azure-light')).toBe('kanagawa-light')
    expect(resolveStoredTheme('deepsea-dark')).toBe('kanagawa-dark')
    expect(resolveStoredTheme('unknown-dark')).toBe('flexoki-dark')
  })

  test('readStoredTheme 读取 storage 时应用同一迁移规则', () => {
    let stored = 'sakura-dark'
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => (key === THEME_STORAGE_KEY ? stored : null),
      },
    })
    try {
      expect(readStoredTheme()).toBe('camellia-dark')
      stored = 'unknown-light'
      expect(readStoredTheme()).toBe('flexoki-dark')
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor)
      else delete (globalThis as { localStorage?: unknown }).localStorage
    }
  })
})
