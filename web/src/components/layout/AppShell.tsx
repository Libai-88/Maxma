import { Suspense, lazy, useState, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/sonner'
import { ErrorBoundary } from '@/components/common/ErrorBoundary'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { Sidebar } from '@/components/layout/Sidebar'
import { startNewSession } from '@/lib/sessionIntent'
import { useExtensionUpdateNotice } from '@/hooks/useExtensionUpdateNotice'
import { useMediaViewer } from '@/components/common/MediaViewer'

// P4：这三件全局浮层连同其图标/命令表是首屏 chunk 的最大头，只在用到时再加载。
const SessionDrawer = lazy(() => import('@/components/layout/SessionDrawer').then((module) => ({ default: module.SessionDrawer })))
const GlobalCommandPalette = lazy(() => import('@/components/layout/GlobalCommandPalette').then((module) => ({ default: module.GlobalCommandPalette })))
const MediaViewer = lazy(() => import('@/components/common/MediaViewer').then((module) => ({ default: module.MediaViewer })))

/**
 * 懒加载浮层的占位。
 *
 * `Suspense fallback={null}` 的代价：第一次按 Ctrl+K 时 chunk 还在路上，
 * 屏幕上一片空白，看起来像快捷键没生效。占位先把遮罩与面板外壳画出来，
 * 真实面板到了再换进去——用户看到的是"正在开"，不是"没反应"。
 */
function OverlaySkeleton({ side }: { side: 'center' | 'left' }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/15 backdrop-blur-[2px]" aria-busy="true" aria-label="正在打开">
      {side === 'center' ? (
        <div className="mx-auto mt-[12vh] w-[min(680px,92vw)] rounded-xl border border-border bg-popover p-2 shadow-lg">
          <div className="mb-2 flex items-center gap-2 px-2 py-1.5">
            <div className="h-4 w-4 animate-pulse rounded bg-muted" />
            <div className="h-3 w-28 animate-pulse rounded bg-muted" />
          </div>
          {[0, 1, 2].map((row) => <div key={row} className="mb-1 h-9 animate-pulse rounded-md bg-muted/60" />)}
        </div>
      ) : (
        <div className="h-full w-[min(360px,84vw)] border-r border-border bg-popover p-3 shadow-xl">
          {[0, 1, 2, 3].map((row) => <div key={row} className="mb-2 h-9 animate-pulse rounded-md bg-muted/60" />)}
        </div>
      )}
    </div>
  )
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const [sessionDrawerOpen, setSessionDrawerOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  // 抽屉/媒体预览只在首次真正打开后才挂载并加载 chunk；
  // 首屏无条件渲染 lazy 仍会立即下载解析，P4 的"用到才加载"因此失效。
  const [drawerEverOpened, setDrawerEverOpened] = useState(false)
  const mediaOpen = useMediaViewer((s) => s.currentIndex >= 0)
  const [mediaEverOpened, setMediaEverOpened] = useState(false)
  useEffect(() => {
    if (sessionDrawerOpen) setDrawerEverOpened(true)
    if (mediaOpen) setMediaEverOpened(true)
  }, [sessionDrawerOpen, mediaOpen])
  const location = useLocation()
  useExtensionUpdateNotice()
  const navigate = useNavigate()

  // 全局键都在这一处：Ctrl+K 开命令面板、Ctrl+N 新会话、Ctrl+L 回到输入框。
  // 三个都要导航，所以放在 Router 内层，而不是启动编排里。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.repeat) return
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
      <div className="app-shell bg-background text-foreground">
        <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-md focus:bg-popover focus:px-3 focus:py-2">跳到主要内容</a>
        <Sidebar onToggleSessions={() => setSessionDrawerOpen((v) => !v)} onOpenPalette={() => setPaletteOpen(true)} />
        {drawerEverOpened && (
          <Suspense fallback={sessionDrawerOpen ? <OverlaySkeleton side="left" /> : null}>
            <SessionDrawer open={sessionDrawerOpen} onClose={() => setSessionDrawerOpen(false)} />
          </Suspense>
        )}
        <main id="main-content" className="app-main" tabIndex={-1} aria-label="对话工作区">
          <ErrorBoundary resetKey={location.pathname}>{children}</ErrorBoundary>
        </main>
      </div>
      {paletteOpen && (
        <Suspense fallback={<OverlaySkeleton side="center" />}>
          <GlobalCommandPalette
            onClose={() => setPaletteOpen(false)}
            onOpenSessions={() => setSessionDrawerOpen(true)}
          />
        </Suspense>
      )}
      <Toaster position="bottom-right" />
      <ConfirmDialog />
      {mediaEverOpened && (
        <Suspense fallback={null}>
          <MediaViewer />
        </Suspense>
      )}
    </TooltipProvider>
  )
}
