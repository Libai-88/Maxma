/**
 * 主题（十套内置配色 × 浅色 / 深色）的唯一入口。
 *
 * 此前主题只有 light / dark 两态：选择即生效、写进 localStorage，
 * 但启动时没人读——重启后选了浅色的人照样看到深色，直到再点开外观页。
 * 引导页更糟：它往 `maxma-theme` 写，外观页读的是 `maxma.theme`，两个键互不相识。
 *
 * 现在把读、写、应用、启动恢复都收在这里；组件只调用 `setTheme`。
 * 旧版本存下的 `light` / `dark` 继续可用，分别迁移到暖纸的浅色 / 深色，
 * 不因为升级把用户已经选过的明暗丢掉（COMPAT-STORAGE-001）。
 */

export const THEME_FAMILY_IDS = [
  'flexoki',
  'everforest',
  'primrose',
  'sakura',
  'kanagawa',
  'sweetcool',
  'deepsea',
  'wisteria',
  'azure',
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
    id: 'flexoki',
    name: '暖纸',
    en: 'Flexoki',
    desc: '暖纸、墨黑与铜青。像一本摊开的笔记，白天最耐看。',
  },
  {
    id: 'everforest',
    name: '苔原',
    en: 'Everforest',
    desc: '奶油纸与苔绿，低饱和、护眼，适合长时间阅读。',
  },
  {
    id: 'primrose',
    name: '蜜桃',
    en: 'Primrose Peach',
    desc: '蜜桃、报春粉与暖白；深色是安静的暖夜。',
  },
  {
    id: 'sakura',
    name: '樱花',
    en: 'Light Pink',
    desc: '灰粉与炭黑，轻但不幼稚；深色留一点樱花的亮度。',
  },
  {
    id: 'kanagawa',
    name: '墨浪',
    en: 'Kanagawa',
    desc: '墨蓝、浪白与橘，安静，但强调色有锋利的边。',
  },
  {
    id: 'sweetcool',
    name: '甜酷',
    en: 'Sweet Cool',
    desc: '甜酷粉压炭黑，甜是点缀、酷是底；深色干净得像关机。',
  },
  {
    id: 'deepsea',
    name: '深海',
    en: 'Deep Sea',
    desc: '深海蓝配柔奶白，一冷一暖，看得久也不累。',
  },
  {
    id: 'wisteria',
    name: '藤紫',
    en: 'Wisteria',
    desc: '藤紫配钛啡绿，紫只在强调处出现，其余是一层灰绿。',
  },
  {
    id: 'azure',
    name: '蔚蓝',
    en: 'Azure',
    desc: '捣蓝做主色、清水蓝做撞色，同一色的深浅对话。',
  },
  {
    id: 'camellia',
    name: '茶花',
    en: 'Camellia',
    desc: '茶花红点在没有白度的那层纸上，红得克制。',
  },
]

/** 沿用旧外观页的持久化键，保证升级后已保存的偏好不丢（COMPAT-STORAGE-001）。 */
export const THEME_STORAGE_KEY = 'maxma.theme'

export const DEFAULT_THEME: ThemeId = 'flexoki-dark'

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

export function readStoredTheme(): ThemeId {
  try {
    const value = globalThis.localStorage?.getItem(THEME_STORAGE_KEY)
    // 旧两态版本的值：迁移到暖纸家族，避免升级后选中态凭空消失。
    if (value === 'light') return 'flexoki-light'
    if (value === 'dark') return 'flexoki-dark'
    return isThemeId(value) ? value : DEFAULT_THEME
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
