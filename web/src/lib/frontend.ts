/**
 * 前端壳层：Kanna 风格（默认）与经典 Maxma。
 *
 * 与主题正交：主题管颜色，壳层管页面结构、侧栏与对话排版。
 * localStorage 只作为首帧缓存；跨端口持久化由后端 /ui-preferences 完成。
 */

export const FRONTEND_IDS = ['kanna', 'classic'] as const
export type FrontendId = (typeof FRONTEND_IDS)[number]

export interface UiPreferences {
  frontend: FrontendId
}

export const FRONTEND_STORAGE_KEY = 'maxma.frontend'
export const DEFAULT_FRONTEND: FrontendId = 'kanna'

export function normalizeFrontend(value: unknown): FrontendId {
  return value === 'classic' ? 'classic' : 'kanna'
}

export function readStoredFrontend(): FrontendId {
  try {
    return normalizeFrontend(globalThis.localStorage?.getItem(FRONTEND_STORAGE_KEY))
  } catch {
    return DEFAULT_FRONTEND
  }
}

export function applyFrontend(frontend: FrontendId): void {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-frontend', normalizeFrontend(frontend))
}

export function persistFrontend(frontend: FrontendId): void {
  try {
    globalThis.localStorage?.setItem(FRONTEND_STORAGE_KEY, normalizeFrontend(frontend))
  } catch {
    /* 存储不可用时仍可本次会话内切换 */
  }
}

export function restoreFrontend(): FrontendId {
  const frontend = readStoredFrontend()
  applyFrontend(frontend)
  return frontend
}
