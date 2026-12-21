/**
 * 演示文稿主题与字体。颜色只在这里集中定义，渲染层与导出层都从主题取色。
 */
import type { DeckFontFamily, DeckTheme, DeckThemeId } from '@/types/deck'

export const DECK_THEMES: readonly DeckTheme[] = [
  {
    id: 'midnight',
    label: '深空青',
    background: '#0F172A',
    surface: '#1E293B',
    text: '#F8FAFC',
    muted: '#CBD5E1',
    accent: '#2DD4BF',
    accentSoft: '#134E4A',
    accentText: '#042F2E',
    border: '#334155',
    chart: ['#2DD4BF', '#60A5FA', '#FBBF24', '#FB7185', '#34D399'],
  },
  {
    id: 'paper',
    label: '暖纸',
    background: '#F7F3EA',
    surface: '#FFFDF8',
    text: '#1F2937',
    muted: '#5B6472',
    accent: '#B45309',
    accentSoft: '#FDE68A',
    accentText: '#FFFFFF',
    border: '#DDD3C3',
    chart: ['#B45309', '#0F766E', '#2563EB', '#BE123C', '#4D7C0F'],
  },
  {
    id: 'forest',
    label: '苔原',
    background: '#F0F5EF',
    surface: '#FFFFFF',
    text: '#1B2A21',
    muted: '#52665A',
    accent: '#1F6F4A',
    accentSoft: '#CDE7D7',
    accentText: '#FFFFFF',
    border: '#C8D8CE',
    chart: ['#1F6F4A', '#0E7490', '#B45309', '#9F1239', '#4D7C0F'],
  },
  {
    id: 'clay',
    label: '陶土',
    background: '#FBF2ED',
    surface: '#FFFFFF',
    text: '#2B1D18',
    muted: '#765E53',
    accent: '#B4532A',
    accentSoft: '#F7D7C4',
    accentText: '#FFFFFF',
    border: '#E8D1C3',
    chart: ['#B4532A', '#0F766E', '#1D4ED8', '#A16207', '#BE123C'],
  },
  {
    id: 'ink',
    label: '墨白',
    background: '#FAFAF8',
    surface: '#FFFFFF',
    text: '#111111',
    muted: '#555555',
    accent: '#3F3F46',
    accentSoft: '#E4E4E7',
    accentText: '#FFFFFF',
    border: '#D4D4D8',
    chart: ['#3F3F46', '#0F766E', '#1D4ED8', '#B45309', '#BE123C'],
  },
] as const

const THEME_BY_ID = new Map<string, DeckTheme>(DECK_THEMES.map((theme) => [theme.id, theme]))

export function deckTheme(themeId: unknown): DeckTheme {
  return THEME_BY_ID.get(typeof themeId === 'string' ? themeId : '') ?? DECK_THEMES[0]!
}

export function isDeckThemeId(value: unknown): value is DeckThemeId {
  return typeof value === 'string' && THEME_BY_ID.has(value)
}

export const DECK_FONT_FACE: Record<DeckFontFamily, string> = {
  sans: 'Microsoft YaHei',
  serif: 'SimSun',
  mono: 'Consolas',
}

export const DECK_FONT_STACK: Record<DeckFontFamily, string> = {
  sans: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif',
  serif: 'Georgia, "Songti SC", "SimSun", serif',
  mono: '"Cascadia Mono", Consolas, "SFMono-Regular", monospace',
}

const HEX_RE = /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3}(?:[0-9a-fA-F]{2})?)?$/

export function deckColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX_RE.test(value.trim()) ? value.trim() : fallback
}

export function stripHash(color: string): string {
  return color.replace(/^#/, '').slice(0, 6).toUpperCase()
}

export function withAlpha(color: string, alpha: number): string {
  const hex = stripHash(color)
  const a = Math.max(0, Math.min(1, alpha))
  return `#${hex}${Math.round(a * 255).toString(16).padStart(2, '0')}`
}
