/**
 * 界面与代码字号档位。
 *
 * 所有字号 token 都从 `--fs-ui-scale` / `--fs-code-scale` 派生，切换档位时
 * 只改这两个变量，整个界面与代码块同步缩放，避免组件各自写死像素。
 */

export const TYPOGRAPHY_SCALES = ['compact', 'standard', 'large', 'xlarge'] as const
export type TypographyScale = (typeof TYPOGRAPHY_SCALES)[number]

export const UI_SCALE_STORAGE_KEY = 'maxma.ui_scale'
export const CODE_SCALE_STORAGE_KEY = 'maxma.code_scale'

export const DEFAULT_UI_SCALE: TypographyScale = 'standard'
export const DEFAULT_CODE_SCALE: TypographyScale = 'standard'

export function normalizeTypographyScale(value: unknown): TypographyScale {
  return typeof value === 'string' && (TYPOGRAPHY_SCALES as readonly string[]).includes(value)
    ? value as TypographyScale
    : 'standard'
}

function readScale(key: string, fallback: TypographyScale): TypographyScale {
  try {
    return normalizeTypographyScale(globalThis.localStorage?.getItem(key) ?? fallback)
  } catch {
    return fallback
  }
}

export function readUiScale(): TypographyScale {
  return readScale(UI_SCALE_STORAGE_KEY, DEFAULT_UI_SCALE)
}

export function readCodeScale(): TypographyScale {
  return readScale(CODE_SCALE_STORAGE_KEY, DEFAULT_CODE_SCALE)
}

export function applyTypography(uiScale: TypographyScale, codeScale: TypographyScale): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.setAttribute('data-ui-scale', normalizeTypographyScale(uiScale))
  root.setAttribute('data-code-scale', normalizeTypographyScale(codeScale))
}

function persistScale(key: string, value: TypographyScale): void {
  try {
    globalThis.localStorage?.setItem(key, normalizeTypographyScale(value))
  } catch {
    /* 存储不可用时仍可本次会话内切换 */
  }
}

export function setUiScale(value: TypographyScale): void {
  const next = normalizeTypographyScale(value)
  applyTypography(next, readCodeScale())
  persistScale(UI_SCALE_STORAGE_KEY, next)
}

export function setCodeScale(value: TypographyScale): void {
  const next = normalizeTypographyScale(value)
  applyTypography(readUiScale(), next)
  persistScale(CODE_SCALE_STORAGE_KEY, next)
}

export function restoreTypography(): { uiScale: TypographyScale; codeScale: TypographyScale } {
  const uiScale = readUiScale()
  const codeScale = readCodeScale()
  applyTypography(uiScale, codeScale)
  return { uiScale, codeScale }
}
