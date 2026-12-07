import { useState, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/sonner'
import { ErrorBoundary } from '@/components/common/ErrorBoundary'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { MediaViewer } from '@/components/common/MediaViewer'
import { Sidebar } from '@/components/layout/Sidebar'
import { SessionDrawer } from '@/components/layout/SessionDrawer'
import { GlobalCommandPalette } from '@/components/layout/GlobalCommandPalette'
import { startNewSession } from '@/lib/sessionIntent'
import { useExtensionUpdateNotice } from '@/hooks/useExtensionUpdateNotice'

export function AppShell({ children }: { children: React.ReactNode }) {
  const [sessionDrawerOpen, setSessionDrawerOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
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
        <SessionDrawer open={sessionDrawerOpen} onClose={() => setSessionDrawerOpen(false)} />
        <main id="main-content" className="app-main" tabIndex={-1} aria-label="对话工作区">
          <ErrorBoundary resetKey={location.pathname}>{children}</ErrorBoundary>
        </main>
      </div>
      {paletteOpen && (
        <GlobalCommandPalette
          onClose={() => setPaletteOpen(false)}
          onOpenSessions={() => setSessionDrawerOpen(true)}
        />
      )}
      <Toaster position="bottom-right" />
      <ConfirmDialog />
      <MediaViewer />
    </TooltipProvider>
  )
}
