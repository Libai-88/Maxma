import {
  getThemeFamily,
  getThemeMode,
  themeId,
  THEME_FAMILIES,
  type ThemeCategory,
  type ThemeFamilyId,
  type ThemeFamilyMeta,
  type ThemeId,
  type ThemeMode,
} from './theme'

export type ThemeFilterId = 'all' | ThemeCategory

export const THEME_FILTERS: ReadonlyArray<{ id: ThemeFilterId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'youth', label: '元气新潮' },
  { id: 'classic', label: '经典纸墨' },
]

export function filterThemeFamilies(
  filter: ThemeFilterId,
  families: readonly ThemeFamilyMeta[] = THEME_FAMILIES,
): ThemeFamilyMeta[] {
  return filter === 'all' ? [...families] : families.filter((family) => family.category === filter)
}

/** 保持明暗不变，切到下一套家族（供 Alt+T 与「换一套」复用）。 */
export function nextFamilyTheme(
  theme: ThemeId,
  families: readonly ThemeFamilyMeta[] = THEME_FAMILIES,
): ThemeId {
  const currentFamily = getThemeFamily(theme)
  const index = families.findIndex((family) => family.id === currentFamily)
  const next = families[(index + 1 + families.length) % families.length] ?? families[0]
  return themeId(next.id, getThemeMode(theme))
}

/** 随机抽一套不同于当前家族的主题，保留当前明暗（不擅自把浅色用户扔进深色）。 */
export function pickRandomTheme(
  current: ThemeId,
  random: () => number = Math.random,
  families: readonly ThemeFamilyMeta[] = THEME_FAMILIES,
): ThemeId {
  const currentFamily = getThemeFamily(current)
  const pool = families.filter((family) => family.id !== currentFamily)
  if (pool.length === 0) return current
  const raw = Math.floor(random() * pool.length)
  const index = Math.min(pool.length - 1, Math.max(0, raw))
  return themeId(pool[index].id, getThemeMode(current))
}

export interface ThemeCommandMeta {
  id: string
  label: string
  hint: string
  group: string
  theme: ThemeId
  familyId: ThemeFamilyId
  mode: ThemeMode
}

/** 命令面板用的换肤命令：中文名 / 英文名 / 风格标签 / 明暗都可搜。 */
export function buildThemeCommands(
  families: readonly ThemeFamilyMeta[] = THEME_FAMILIES,
): ThemeCommandMeta[] {
  return families.flatMap((family) =>
    (['light', 'dark'] as const).map((mode) => ({
      id: `theme-${family.id}-${mode}`,
      label: `主题：${family.name}（${mode === 'light' ? '浅色' : '深色'}）`,
      hint: `${family.en} · ${family.vibe}`,
      group: '主题换肤',
      theme: themeId(family.id, mode),
      familyId: family.id,
      mode,
    })),
  )
}
