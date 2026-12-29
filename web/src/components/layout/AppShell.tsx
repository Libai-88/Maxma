import { Suspense, lazy, useState, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/sonner'
import { ErrorBoundary } from '@/components/common/ErrorBoundary'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { PromptDialog } from '@/components/common/PromptDialog'
import { Sidebar } from '@/components/layout/Sidebar'
import { KannaSidebar } from '@/components/layout/KannaSidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { startNewSession } from '@/lib/sessionIntent'
import { readStoredTheme, setTheme } from '@/lib/theme'
import { nextFamilyTheme } from '@/lib/themeGallery'
import { useExtensionUpdateNotice } from '@/hooks/useExtensionUpdateNotice'
import { useMediaViewer } from '@/components/common/mediaViewerStore'
import { useFrontendStore } from '@/stores/frontend'
import { useSessionStore } from '@/stores/session'
import { cn } from '@/lib/utils'
import {
  loadGlobalCommandPalette,
  loadSessionDrawer,
  preloadGlobalCommandPalette,
  preloadSessionDrawer,
} from '@/lib/overlay-preload'

// P4：这三件全局浮层连同其图标/命令表是首屏 chunk 的最大头，只在用到时再加载；
// 加载器与预热共用缓存 Promise，空闲预热后首次打开零 chunk 等待。
const SessionDrawer = lazy(loadSessionDrawer)
const GlobalCommandPalette = lazy(loadGlobalCommandPalette)
const MediaViewer = lazy(() => import('@/components/common/MediaViewer').then((module) => ({ default: module.MediaViewer })))
const CoworkNotifications = lazy(() => import('@/components/cowork/CoworkNotifications'))

/** 懒加载浮层的占位：外壳尺寸与真实面板一致，chunk 到位时不跳。 */
function OverlaySkeleton({ side }: { side: 'center' | 'left' }) {
  if (side === 'left') {
    return (
      <div
        className="motion-drawer-left-in flex h-full w-64 shrink-0 flex-col border-r border-[var(--nd-rule-strong)] bg-background"
        aria-busy="true"
        aria-label="正在打开会话列表"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--nd-rule-strong)] px-4">
          <Skeleton className="h-3 w-16" />
          <div className="flex gap-1">
            <Skeleton className="size-7 rounded-md" />
            <Skeleton className="size-7 rounded-md" />
          </div>
        </div>
        <div className="flex flex-col gap-1.5 p-3">
          <Skeleton className="h-8 w-full rounded-md" />
          {[0, 1, 2, 3, 4].map((row) => (
            <Skeleton key={row} className="h-8 w-full rounded-md" />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-[90] flex items-start justify-center bg-black/30 px-4 pt-[12vh]"
      aria-busy="true"
      aria-label="正在打开命令面板"
    >
      <div className="motion-pop-in w-[min(560px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-[var(--nd-rule-strong)] bg-popover/95 text-foreground elev-3">
        <div className="flex items-center gap-2.5 border-b border-[var(--nd-rule)] px-4 py-3">
          <Skeleton className="size-4 rounded-md" />
          <Skeleton className="h-3.5 w-32" />
        </div>
        <div className="flex flex-col gap-1 p-1.5">
          {[0, 1, 2, 3, 4].map((row) => (
            <Skeleton key={row} className="h-8 w-full rounded-md" />
          ))}
        </div>
      </div>
    </div>
  )
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const [sessionDrawerOpen, setSessionDrawerOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  // 抽屉/媒体预览只在首次真正打开后才挂载并加载 chunk；
  // 首屏无条件渲染 lazy 仍会立即下载解析，P4 的"用到才加载"因此失效。
  const [drawerEverOpened, setDrawerEverOpened] = useState(false)
  const [paletteEverOpened, setPaletteEverOpened] = useState(false)
  const mediaOpen = useMediaViewer((s) => s.currentIndex >= 0)
  const [mediaEverOpened, setMediaEverOpened] = useState(false)
  // 派生“已挂载”条件：open 当帧即满足挂载条件（省掉 effect 二次 render），
  // everOpened 在 effect 置位后保持常驻以保留卸载动画/局部状态。
  const drawerMounted = drawerEverOpened || sessionDrawerOpen
  const paletteMounted = paletteEverOpened || paletteOpen
  const mediaMounted = mediaEverOpened || mediaOpen
  useEffect(() => {
    if (sessionDrawerOpen) setDrawerEverOpened(true)
    if (paletteOpen) setPaletteEverOpened(true)
    if (mediaOpen) setMediaEverOpened(true)
  }, [sessionDrawerOpen, paletteOpen, mediaOpen])

  // 空闲时提前把命令面板与会话抽屉模块拉入缓存，首次 Ctrl+K 直接命中已加载模块。
  useEffect(() => {
    let cancelled = false
    const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }
    const run = () => {
      if (cancelled) return
      void preloadGlobalCommandPalette().then(() => { if (!cancelled) return preloadSessionDrawer() })
    }
    const timer = window.setTimeout(() => {
      if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(run, { timeout: 1200 })
      else run()
    }, 220)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [])
  const location = useLocation()
  useEffect(() => setSessionDrawerOpen(false), [location.pathname])
  const frontend = useFrontendStore((state) => state.frontend)
  const hideKannaSidebar = frontend === 'kanna' && location.pathname === '/settings'
  useExtensionUpdateNotice()
  const navigate = useNavigate()
  const currentSessionId = useSessionStore((s) => s.sessionId)

  // 悬浮球跨窗口会话同步：接收对方窗口的切会话广播；本窗口切会话时通知其它窗口。
  useEffect(() => {
    const comp = window.maxmaDesktop?.companion
    if (!comp) return
    const onSync = (sid: string) => {
      if (sid && sid !== useSessionStore.getState().sessionId) void useSessionStore.getState().switchSession(sid)
    }
    const onOpenSettings = () => { void navigate('/settings?section=voice') }
    comp.onSessionSync(onSync)
    window.addEventListener('maxma:companion-open-settings', onOpenSettings)
    return () => {
      comp.offSessionSync(onSync)
      window.removeEventListener('maxma:companion-open-settings', onOpenSettings)
    }
  }, [navigate])

  useEffect(() => {
    if (currentSessionId && window.maxmaDesktop?.companion) void window.maxmaDesktop.companion.broadcastSession(currentSessionId)
  }, [currentSessionId])

  // 全局键都在这一处：Ctrl+K 开命令面板、Ctrl+N 新会话、Ctrl+L 回到输入框、Alt+T 换下一套主题。
  // 前三个都要导航，所以放在 Router 内层，而不是启动编排里。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 't') {
        e.preventDefault()
        setTheme(nextFamilyTheme(readStoredTheme()))
        return
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === 'k') {
        e.preventDefault()
        setPaletteOpen((open) => !open)
      } else if (key === 'n') {
        // 当前这块本来就空着时不再开新的，与标签栏 / 抽屉 / 命令面板同一口径。
        e.preventDefault()
        void startNewSession().then(() => { void navigate('/') })
      } else if (key === 'l') {
        e.preventDefault()
        navigateThenFocus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate, location.pathname])

  /** 输入框只在对话页挂载；从别的页按 Ctrl+L 得先把人带到对话页再聚焦。 */
  function navigateThenFocus() {
    const focus = () => window.dispatchEvent(new CustomEvent('maxma:focus-composer'))
    if (location.pathname === '/') {
      focus()
      return
    }
    void navigate('/')
    window.setTimeout(focus, 160)
  }

  return (
    <TooltipProvider>
      <div
        className={cn('app-shell bg-background text-foreground', frontend === 'kanna' && 'kanna-shell')}
        data-shell={frontend}
      >
        <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-md focus:bg-popover focus:px-3 focus:py-2">跳到主要内容</a>
        {frontend === 'kanna' && !hideKannaSidebar ? (
          <KannaSidebar
            onToggleSessions={() => setSessionDrawerOpen((v) => !v)}
            onOpenPalette={() => setPaletteOpen(true)}
          />
        ) : frontend === 'classic' ? (
          <Sidebar
            onToggleSessions={() => setSessionDrawerOpen((v) => !v)}
            onOpenPalette={() => setPaletteOpen(true)}
          />
        ) : null}
        {drawerMounted && (
          <Suspense fallback={sessionDrawerOpen ? <OverlaySkeleton side="left" /> : null}>
            <SessionDrawer open={sessionDrawerOpen} onClose={() => setSessionDrawerOpen(false)} />
          </Suspense>
        )}
        <main
          id="main-content"
          className={cn('app-main', frontend === 'kanna' && 'kanna-main', hideKannaSidebar && 'kanna-main--settings')}
          tabIndex={-1}
          aria-label="对话工作区"
        >
          <ErrorBoundary resetKey={location.pathname}>{children}</ErrorBoundary>
        </main>
      </div>
      <Suspense fallback={null}><CoworkNotifications /></Suspense>
      {paletteMounted && (
        <div className="relative z-[90]">
          <Suspense fallback={paletteOpen ? <OverlaySkeleton side="center" /> : null}>
            <GlobalCommandPalette
              open={paletteOpen}
              onClose={() => setPaletteOpen(false)}
              onOpenSessions={() => setSessionDrawerOpen(true)}
            />
          </Suspense>
        </div>
      )}
      <Toaster position="bottom-right" />
      <ConfirmDialog />
      <PromptDialog />
      {mediaMounted && (
        <Suspense fallback={null}>
          <MediaViewer />
        </Suspense>
      )}
    </TooltipProvider>
  )
}
