/**
 * 演示模板的语义色解析。
 *
 * 模板 JSON 里的颜色写成 @token 而不是真实色值，套用时按当前主题解析，
 * 所以同一套模板在五套主题下都成立。除主题已有的颜色外，其余 token 都由
 * 主题色按固定比例混合得到——不引入第二套调色板。
 */
import type { DeckTheme } from '@/types/deck'

const TOKEN_RE = /^@[a-z][a-zA-Z]*$/

function parseHex(color: string): [number, number, number] | null {
  const hex = color.replace(/^#/, '')
  if (hex.length === 3) {
    const [r, g, b] = hex.split('')
    return [parseInt(`${r}${r}`, 16), parseInt(`${g}${g}`, 16), parseInt(`${b}${b}`, 16)]
  }
  if (hex.length === 6 || hex.length === 8) {
    const value = Number.parseInt(hex.slice(0, 6), 16)
    if (!Number.isFinite(value)) return null
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
  }
  return null
}

function toHex(rgb: [number, number, number]): string {
  return `#${rgb
    .map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`
}

/** 把 a 按 t（0..1）混入 b：t=0 得到 a，t=1 得到 b。 */
export function mixColor(a: string, b: string, t: number): string {
  const from = parseHex(a)
  const to = parseHex(b)
  if (!from || !to) return a
  const ratio = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0))
  return toHex([
    from[0] + (to[0] - from[0]) * ratio,
    from[1] + (to[1] - from[1]) * ratio,
    from[2] + (to[2] - from[2]) * ratio,
  ])
}

function relativeLuminance(color: string): number {
  const rgb = parseHex(color)
  if (!rgb) return 1
  const [r, g, b] = rgb.map((value) => {
    const channel = value / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * 主题色之外的派生色。
 *
 * inverse 是「与页面底色反差的那一极」：深色主题下取主题的面板色（比底色亮一档），
 * 浅色主题下取主题的文字色（深墨）。两种情况下封面都是「反差面板 + 反色文字」，
 * 观感层级一致，不会在深色主题里翻出一张刺眼的白封面。
 */
export function deckTokenColors(theme: DeckTheme): Record<string, string> {
  const dark = relativeLuminance(theme.background) < 0.5
  const inverse = dark ? theme.surface : theme.text
  const inverseText = dark ? theme.text : theme.surface
  return {
    background: theme.background,
    surface: theme.surface,
    surfaceAlt: mixColor(theme.surface, theme.background, 0.55),
    inverse,
    inverseSoft: mixColor(inverse, theme.background, 0.18),
    inverseText,
    inverseSoftText: mixColor(inverseText, inverse, 0.34),
    text: theme.text,
    textSoft: mixColor(theme.text, theme.background, 0.28),
    muted: theme.muted,
    accent: theme.accent,
    border: theme.border,
    borderStrong: mixColor(theme.border, theme.text, 0.35),
    imageSlot: mixColor(theme.surface, theme.border, 0.45),
  }
}

/** 解析模板色值：@token 按主题取值，普通色值原样返回。 */
export function resolveDeckToken(value: string, theme: DeckTheme): string {
  if (!value || !TOKEN_RE.test(value)) return value
  const table = deckTokenColors(theme)
  return table[value.slice(1)] ?? theme.text
}
