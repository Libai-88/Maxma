/**
 * 主题（六套内置配色 × 浅色 / 深色）的唯一入口。
 *
 * 读写、应用与启动恢复都收在这里，组件只调用 `setTheme`。旧版本保存的
 * 两态值或已停用家族 ID 会在读取时映射到当前家族，并保留原来的明暗模式。
 */

export const THEME_FAMILY_IDS = [
  'graphite',
  'flexoki',
  'mono',
  'everforest',
  'kanagawa',
  'camellia',
] as const

export type ThemeFamilyId = (typeof THEME_FAMILY_IDS)[number]
export type ThemeMode = 'light' | 'dark'
export type ThemeId = `${ThemeFamilyId}-${ThemeMode}`

export interface ThemeFamilyMeta {
  id: ThemeFamilyId
  name: string
  en: string
  desc: string
}

export const THEME_FAMILIES: readonly ThemeFamilyMeta[] = [
  {
    id: 'graphite',
    name: '石墨',
    en: 'Graphite',
    desc: '冷调石墨底与清亮蓝主色，靠明暗阶梯和发丝线建立利落的深浅层次。',
  },
  {
    id: 'flexoki',
    name: '暖纸',
    en: 'Flexoki',
    desc: '暖白纸底与深墨文字，铜青主色适合长时间阅读和写作。',
  },
  {
    id: 'mono',
    name: '墨白',
    en: 'Monochrome',
    desc: '纯白底黑字与纯黑底白字，只用明暗建立清晰层级。',
  },
  {
    id: 'everforest',
    name: '苔原',
    en: 'Everforest',
    desc: '米白与灰绿林荫，低饱和苔绿配陶土色点缀。',
  },
  {
    id: 'kanagawa',
    name: '墨浪',
    en: 'Kanagawa',
    desc: '砂纸与墨蓝夜海，群青主色配秋赭色小面积点缀。',
  },
  {
    id: 'camellia',
    name: '茶花',
    en: 'Camellia',
    desc: '浅绯纸底与深绛红，青玉色撞色带来克制的辨识度。',
  },
]

/** 沿用旧外观页的持久化键，保证升级后已保存的偏好不丢（COMPAT-STORAGE-001）。 */
export const THEME_STORAGE_KEY = 'maxma.theme'

export const DEFAULT_THEME: ThemeId = 'graphite-dark'

const LEGACY_THEME_FAMILIES: Readonly<Record<string, ThemeFamilyId>> = {
  primrose: 'camellia',
  sakura: 'camellia',
  sweetcool: 'camellia',
  deepsea: 'kanagawa',
  wisteria: 'kanagawa',
  azure: 'kanagawa',
}

export function themeId(family: ThemeFamilyId, mode: ThemeMode): ThemeId {
  return `${family}-${mode}`
}

export function getThemeMode(theme: ThemeId): ThemeMode {
  return theme.endsWith('-dark') ? 'dark' : 'light'
}

export function getThemeFamily(theme: ThemeId): ThemeFamilyId {
  return theme.slice(0, theme.lastIndexOf('-')) as ThemeFamilyId
}

export function isThemeId(value: unknown): value is ThemeId {
  if (typeof value !== 'string') return false
  return THEME_FAMILY_IDS.some((family) => value === `${family}-light` || value === `${family}-dark`)
}

export function resolveStoredTheme(value: unknown): ThemeId {
  // 两态旧值没有记录家族：迁移到当前默认家族，而不是把用户钉在上一代默认上。
  if (value === 'light') return 'graphite-light'
  if (value === 'dark') return 'graphite-dark'
  if (isThemeId(value)) return value

  if (typeof value === 'string') {
    const match = /^([a-z]+)-(light|dark)$/.exec(value)
    if (match) {
      const family = LEGACY_THEME_FAMILIES[match[1]]
      if (family) return themeId(family, match[2] as ThemeMode)
    }
  }

  return DEFAULT_THEME
}

export function readStoredTheme(): ThemeId {
  try {
    return resolveStoredTheme(globalThis.localStorage?.getItem(THEME_STORAGE_KEY))
  } catch {
    return DEFAULT_THEME
  }
}

/** 只作用于当前文档：切换 `dark` 类、`data-theme` 与 `color-scheme`。 */
export function applyTheme(theme: ThemeId): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const mode = getThemeMode(theme)
  root.classList.toggle('dark', mode === 'dark')
  root.setAttribute('data-theme', theme)
  // 切换主题时同步引导色：splash 可能在后端就绪前仍挂在页面上。
  root.setAttribute('data-boot-tone', mode)
  root.style.colorScheme = mode
}

export function persistTheme(theme: ThemeId): void {
  try {
    globalThis.localStorage?.setItem(THEME_STORAGE_KEY, theme)
  } catch {
    /* 忽略持久化失败（隐私模式 / 存储被禁用） */
  }
}

/** 用户主动切换：交叉淡入生效 + 落盘。
 *
 * 主题是整套色板替换（背景、边框、文字、强调色同时变），硬切会在眼睛上"闪一下"。
 * 支持 View Transition 的浏览器把切换包进一次快照淡入（240ms，与 --motion-base 同档）；
 * 不支持的、或用户开了"减少动态效果"，就直接切——宁可硬切也不给晕动症添麻烦。
 */
export function setTheme(theme: ThemeId): void {
  persistTheme(theme)
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void> }
  }
  const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  if (typeof doc.startViewTransition !== 'function' || reduce) {
    applyTheme(theme)
    return
  }
  try {
    doc.startViewTransition(() => applyTheme(theme))
  } catch {
    // 快照被前一次未结束的过渡占着时 startViewTransition 会抛：退回硬切，别让主题切不动。
    applyTheme(theme)
  }
}

/** 启动时恢复：把上次保存的偏好应用到文档，避免首屏闪一次深色。 */
export function restoreTheme(): ThemeId {
  const theme = readStoredTheme()
  applyTheme(theme)
  return theme
}
