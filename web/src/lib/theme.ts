/**
 * 内置主题家族（浅色 / 深色）的唯一入口。
 *
 * 读写、应用与启动恢复都收在这里，组件只调用 `setTheme`。旧版本保存的
 * 两态值或已停用家族 ID 会在读取时映射到当前家族，并保留原来的明暗模式。
 */

export const THEME_FAMILY_IDS = [
  'graphite',
  'letterpress',
  'catppuccin',
  'rosepine',
  'ayu',
  'vitesse',
  'flexoki',
  'mono',
  'everforest',
  'kanagawa',
  'camellia',
] as const

export type ThemeFamilyId = (typeof THEME_FAMILY_IDS)[number]
export type ThemeMode = 'light' | 'dark'
export type ThemeId = `${ThemeFamilyId}-${ThemeMode}`
/** 主题风格分类：youth = 年轻元气/个性向，classic = 低干扰经典阅读向。 */
export type ThemeCategory = 'youth' | 'classic'

export interface ThemeFamilyMeta {
  id: ThemeFamilyId
  name: string
  en: string
  desc: string
  category: ThemeCategory
  /** 卡片上的一句话场景标签（如「清爽自习」）。 */
  vibe: string
}

export const THEME_FAMILIES: readonly ThemeFamilyMeta[] = [
  {
    id: 'graphite',
    name: '石墨',
    en: 'Graphite',
    desc: '冷调石墨底与清亮蓝主色，靠明暗阶梯和发丝线建立利落的深浅层次。',
    category: 'classic',
    vibe: '百搭专注',
  },
  {
    id: 'letterpress',
    name: '蓝墨信笺',
    en: 'Maxma Letterpress',
    desc: '暖纸配钴蓝，深色像蓝墨水。翻找资料时认松石青，收到任务成果时认陶红。',
    category: 'classic',
    vibe: 'Maxma 原创配色',
  },
  {
    id: 'catppuccin',
    name: '猫咖奶泡',
    en: 'Catppuccin',
    desc: 'Catppuccin 官方色板 Latte 奶灰与 Mocha 柔蓝，明亮或深夜都柔和耐读。',
    category: 'youth',
    vibe: '奶泡自习',
  },
  {
    id: 'rosepine',
    name: '雾玫瑰',
    en: 'Rosé Pine',
    desc: 'Rosé Pine 官方色板 Dawn 奶油玫瑰纸与 Moon 暮色玫瑰，配松青与暖金点缀。',
    category: 'youth',
    vibe: '玫瑰信笺',
  },
  {
    id: 'ayu',
    name: '琥珀暖阳',
    en: 'Ayu',
    desc: 'Ayu 官方色板 Light 琥珀橙与 Mirage 琥珀金，主按钮暖色提神，青蓝链接清爽。',
    category: 'youth',
    vibe: '焦糖午后',
  },
  {
    id: 'vitesse',
    name: '森屿极简',
    en: 'Vitesse',
    desc: 'antfu Vitesse 官方主题森林绿与焦糖点缀，留白充足、长文与代码阅读友好。',
    category: 'youth',
    vibe: '森屿留白',
  },
  {
    id: 'flexoki',
    name: '暖纸',
    en: 'Flexoki',
    desc: '暖白纸底与深墨文字，铜青主色适合长时间阅读和写作。',
    category: 'classic',
    vibe: '纸感阅读',
  },
  {
    id: 'mono',
    name: '墨白',
    en: 'Monochrome',
    desc: '纯白底黑字与纯黑底白字，只用明暗建立清晰层级。',
    category: 'classic',
    vibe: '纯粹黑白',
  },
  {
    id: 'everforest',
    name: '苔原',
    en: 'Everforest',
    desc: '米白与灰绿林荫，低饱和苔绿配陶土色点缀。',
    category: 'classic',
    vibe: '森林漫步',
  },
  {
    id: 'kanagawa',
    name: '墨浪',
    en: 'Kanagawa',
    desc: '砂纸与墨蓝夜海，群青主色配秋赭色小面积点缀。',
    category: 'classic',
    vibe: '浮世夜色',
  },
  {
    id: 'camellia',
    name: '茶花',
    en: 'Camellia',
    desc: '浅绯纸底与深绛红，青玉色撞色带来克制的辨识度。',
    category: 'classic',
    vibe: '复古胶片',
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
  // v2.8.29 四套自研年轻主题停用后按气质与角色最接近的成熟家族承接，保留明暗模式。
  soda: 'catppuccin',
  sunset: 'ayu',
  peach: 'rosepine',
  tide: 'vitesse',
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
 * 支持 View Transition 的浏览器把切换包进一次快照淡入（100ms，164Hz 高刷屏实测满刷新率）；
 * 不支持的、或用户开了"减少动态效果"，就直接切——宁可硬切也不给晕动症添麻烦。
 */
let transitionSeq = 0
let appliedSeq = 0
let activeViewTransition: { skipTransition?: () => void; finished: Promise<unknown> } | null = null

// 快照交叉淡化期间标记 data-theme-vt="running"：旧快照已先拍好（保留模糊质感），
// 实时 DOM 的浮层玻璃模糊在过渡期间临时休眠，避免浏览器对活页逐帧重算 backdrop-filter。
function setThemeVtFlag(running: boolean): void {
  try {
    if (running) document.documentElement.setAttribute('data-theme-vt', 'running')
    else document.documentElement.removeAttribute('data-theme-vt')
  } catch { /* DOM 不可用时忽略 */ }
}

export function applyThemeTransition(theme: ThemeId): void {
  if (typeof document === 'undefined') return
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void>; ready?: Promise<void> }
  }
  const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  if (typeof doc.startViewTransition !== 'function' || reduce) {
    setThemeVtFlag(false)
    applyTheme(theme)
    return
  }
  const seq = ++transitionSeq
  try {
    // 快速连点（Alt+T / 画廊「换一套」）时主动让上一次过渡退场，避免快照互相打断堆积。
    activeViewTransition?.skipTransition?.()
    const transition = doc.startViewTransition(() => {
      appliedSeq = seq
      applyTheme(theme)
      setThemeVtFlag(true)
    })
    activeViewTransition = transition
    transition.ready?.catch(() => {})
    void transition.finished.then(() => onSettled(), () => onSettled())
    function onSettled() {
      if (activeViewTransition === transition) {
        activeViewTransition = null
        setThemeVtFlag(false)
      }
      // 过渡若被跳过且回调尚未执行（隐藏窗口/打断），兜底把最新一次主题切到位，
      // 但绝不覆盖更新一次的主题请求。
      if (appliedSeq < seq && seq === transitionSeq) applyTheme(theme)
    }
  } catch {
    // 快照被前一次未结束的过渡占着时 startViewTransition 会抛：退回硬切，别让主题切不动。
    setThemeVtFlag(false)
    appliedSeq = seq
    applyTheme(theme)
  }
}

/** 正式切换并落盘（View Transition 交叉淡入）。 */
export const THEME_CHANGED_EVENT = 'maxma:theme-changed'

export function setTheme(theme: ThemeId): void {
  persistTheme(theme)
  applyThemeTransition(theme)
  // 让已挂载的外观页同步「已保存主题」状态（Alt+T / 命令面板换肤不经过外观页内部 state）。
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(THEME_CHANGED_EVENT, { detail: theme }))
  }
}

/** 启动时恢复：把上次保存的偏好应用到文档，避免首屏闪一次深色。 */
export function restoreTheme(): ThemeId {
  const theme = readStoredTheme()
  applyTheme(theme)
  return theme
}
