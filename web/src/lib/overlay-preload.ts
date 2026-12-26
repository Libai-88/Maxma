/**
 * overlay-preload.ts — 全局浮层（命令面板 / 会话抽屉）的懒加载工厂与预热。
 *
 * 与 AppShell 的 lazy(...) 共用同一份 Promise 缓存：空闲预热或悬停搜索按钮预热后，
 * 首次按 Ctrl+K 不再等待 chunk 网络下载与模块解析，也不经过多一轮渲染占位。
 */

let palettePromise: Promise<{ default: (typeof import('@/components/layout/GlobalCommandPalette'))['GlobalCommandPalette'] }> | null = null
let drawerPromise: Promise<{ default: (typeof import('@/components/layout/SessionDrawer'))['SessionDrawer'] }> | null = null

export function loadGlobalCommandPalette() {
  if (!palettePromise) {
    palettePromise = import('@/components/layout/GlobalCommandPalette')
      .then((m) => ({ default: m.GlobalCommandPalette }))
      .catch((err) => { palettePromise = null; throw err })
  }
  return palettePromise
}

export function preloadGlobalCommandPalette(): Promise<unknown> {
  return loadGlobalCommandPalette().catch(() => {})
}

export function loadSessionDrawer() {
  if (!drawerPromise) {
    drawerPromise = import('@/components/layout/SessionDrawer')
      .then((m) => ({ default: m.SessionDrawer }))
      .catch((err) => { drawerPromise = null; throw err })
  }
  return drawerPromise
}

export function preloadSessionDrawer(): Promise<unknown> {
  return loadSessionDrawer().catch(() => {})
}
