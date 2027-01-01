import { describe, expect, test } from 'bun:test'
import {
  applyThemeTransition,
  getThemeFamily,
  getThemeMode,
  isThemeId,
  readStoredTheme,
  resolveStoredTheme,
  setTheme,
  themeId,
  THEME_CHANGED_EVENT,
  THEME_FAMILIES,
  THEME_FAMILY_IDS,
  THEME_STORAGE_KEY,
} from '../src/lib/theme.ts'

describe('theme ids', () => {
  test('每套家族都有浅色与深色', () => {
    expect(THEME_FAMILIES).toHaveLength(11)
    expect(THEME_FAMILY_IDS).toEqual([
      'graphite', 'letterpress', 'catppuccin', 'rosepine', 'ayu', 'vitesse',
      'flexoki', 'mono', 'everforest', 'kanagawa', 'camellia',
    ])
    for (const family of THEME_FAMILIES) {
      expect(isThemeId(themeId(family.id, 'light'))).toBe(true)
      expect(isThemeId(themeId(family.id, 'dark'))).toBe(true)
      expect(getThemeFamily(themeId(family.id, 'dark'))).toBe(family.id)
      expect(getThemeMode(themeId(family.id, 'dark'))).toBe('dark')
      expect(family.category === 'youth' || family.category === 'classic').toBe(true)
      expect(family.vibe.length).toBeGreaterThan(0)
    }
    expect(THEME_FAMILIES.filter((f) => f.category === 'youth').map((f) => f.id)).toEqual(['catppuccin', 'rosepine', 'ayu', 'vitesse'])
  })

  test('年轻向开源配方家族可直接解析并持久化', () => {
    expect(resolveStoredTheme('catppuccin-light')).toBe('catppuccin-light')
    expect(resolveStoredTheme('rosepine-dark')).toBe('rosepine-dark')
    expect(resolveStoredTheme('ayu-light')).toBe('ayu-light')
    expect(resolveStoredTheme('vitesse-dark')).toBe('vitesse-dark')
  })

  test('旧两态值不是新 ID，由读取层迁移', () => {
    expect(isThemeId('light')).toBe(false)
    expect(isThemeId('dark')).toBe(false)
    expect(isThemeId('flexoki-midnight')).toBe(false)
    expect(isThemeId(null)).toBe(false)
  })

  test('旧两态值与已停用家族保留明暗模式迁移', () => {
    // 两态旧值没有家族记忆：迁移到当前默认家族（石墨），旧默认「暖纸」不再兜底。
    expect(resolveStoredTheme('light')).toBe('graphite-light')
    expect(resolveStoredTheme('dark')).toBe('graphite-dark')
    expect(resolveStoredTheme('primrose-light')).toBe('camellia-light')
    expect(resolveStoredTheme('sakura-dark')).toBe('camellia-dark')
    expect(resolveStoredTheme('sweetcool-light')).toBe('camellia-light')
    expect(resolveStoredTheme('wisteria-dark')).toBe('kanagawa-dark')
    expect(resolveStoredTheme('azure-light')).toBe('kanagawa-light')
    expect(resolveStoredTheme('deepsea-dark')).toBe('kanagawa-dark')
    expect(resolveStoredTheme('soda-light')).toBe('catppuccin-light')
    expect(resolveStoredTheme('sunset-dark')).toBe('ayu-dark')
    expect(resolveStoredTheme('peach-light')).toBe('rosepine-light')
    expect(resolveStoredTheme('tide-dark')).toBe('vitesse-dark')
    expect(resolveStoredTheme('unknown-dark')).toBe('graphite-dark')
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
      expect(readStoredTheme()).toBe('graphite-dark')
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor)
      else delete (globalThis as { localStorage?: unknown }).localStorage
    }
  })

  test('View Transition 回调被跳过未执行时，兜底把最新一次主题落到 DOM', async () => {
    const root = { dataset: {} as Record<string, string>, classList: { toggle() {} }, style: {}, setAttribute(k: string, v: string) { this.dataset[k] = v }, getAttribute(k: string) { return this.dataset[k] } }
    const doc = { documentElement: root, startViewTransition: undefined as unknown }
    const resolvers: Array<() => void> = []
    const callbacks: Array<() => void> = []
    doc.startViewTransition = (cb: () => void) => {
      callbacks.push(cb)
      const p = new Promise<void>((r) => resolvers.push(r))
      return { finished: p }
    }
    const oldDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
    const oldMatch = globalThis.matchMedia
    Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })
    globalThis.matchMedia = (() => ({ matches: false })) as unknown as typeof matchMedia
    try {
      applyThemeTransition('catppuccin-dark')
      applyThemeTransition('rosepine-dark')
      // 两个过渡的回调都没被浏览器调用（模拟跳过/超时），先把最新的 finished resolve
      resolvers[0]?.()
      await Promise.resolve()
      // 第一次请求绝不能覆盖第二次
      expect(root.getAttribute('data-theme')).not.toBe('catppuccin-dark')
      resolvers[1]?.()
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 0))
      expect(root.getAttribute('data-theme')).toBe('rosepine-dark')
    } finally {
      if (oldDoc) Object.defineProperty(globalThis, 'document', oldDoc)
      else delete (globalThis as { document?: unknown }).document
      globalThis.matchMedia = oldMatch
    }
  })

  test('setTheme 落盘后广播 THEME_CHANGED_EVENT 让外观页同步', () => {
    const events: string[] = []
    const store = new Map<string, string>()
    const descLS = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const descWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) } })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { dispatchEvent: (e: { type: string; detail?: string }) => { events.push(e.type + ':' + e.detail); return true }, addEventListener() {}, removeEventListener() {} },
    })
    const root = { dataset: {} as Record<string, string>, classList: { toggle() {} }, style: {}, setAttribute() {}, getAttribute() { return '' } }
    const oldDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: root } })
    try {
      setTheme('ayu-dark')
      expect(store.get(THEME_STORAGE_KEY)).toBe('ayu-dark')
      expect(events).toEqual([THEME_CHANGED_EVENT + ':ayu-dark'])
    } finally {
      if (descLS) Object.defineProperty(globalThis, 'localStorage', descLS)
      else delete (globalThis as { localStorage?: unknown }).localStorage
      if (descWin) Object.defineProperty(globalThis, 'window', descWin)
      else delete (globalThis as { window?: unknown }).window
      if (oldDoc) Object.defineProperty(globalThis, 'document', oldDoc)
      else delete (globalThis as { document?: unknown }).document
    }
  })
})
