import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import {
  Blocks,
  Brain,
  ClipboardList,
  Cpu,
  History,
  LayoutTemplate,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Puzzle,
  Search,
  Settings2,
  X,
} from 'lucide-react'

import { StatusDot } from '@/components/ui/status-dot'
import { useCapabilitiesStore } from '@/stores/capabilities'
import { useChatStore } from '@/stores/chat'
import { useFrontendStore } from '@/stores/frontend'
import { useHealthStore } from '@/stores/health'
import { useSessionStore } from '@/stores/session'
import { useSidebarLayout } from './useSidebarLayout'
import { useSidebarWorkspace } from './sidebarWorkspace'
import { formatSessionWhen, sessionTitle, sessionWhen } from '@/lib/sessionMeta'
import { sessionTabSignal } from '@/lib/sessionTabSignal'
import { startNewSession } from '@/lib/sessionIntent'
import { cn } from '@/lib/utils'
import { preloadRoute } from '@/lib/route-preload'
import { preloadGlobalCommandPalette } from '@/lib/overlay-preload'
import { createNavPillController, type NavPillController } from '@/lib/nav-pill-spring'

const COLLAPSE_KEY = 'maxma.kanna_sidebar_collapsed'

function KannaNavRow({
  to,
  label,
  icon: Icon,
  active,
  collapsed,
}: {
  to: string
  label: string
  icon: typeof MessageSquare
  active: boolean
  collapsed: boolean
}) {
  return (
    <NavLink
      to={to}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      title={collapsed ? label : undefined}
      className={cn('kanna-nav-row', active && 'is-active')}
      onPointerEnter={() => { void preloadRoute(to) }}
      onFocus={() => { void preloadRoute(to) }}
      onTouchStart={() => { void preloadRoute(to) }}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {!collapsed && <span className="truncate">{label}</span>}
    </NavLink>
  )
}

export function KannaSidebar({
  onToggleSessions,
  onOpenPalette,
}: {
  onToggleSessions: () => void
  onOpenPalette: () => void
}) {
  const { mode, collapsed, toggleCollapsed } = useSidebarLayout(COLLAPSE_KEY, 900, 1180)
  const isMobile = mode === 'drawer'
  const [mobileOpen, setMobileOpen] = useState(false)
  const workspace = useSidebarWorkspace()
  const location = useLocation()
  const navigate = useNavigate()

  const sessionId = useSessionStore((state) => state.sessionId)
  const sessions = useSessionStore((state) => state.sessions)
  const switchSession = useSessionStore((state) => state.switchSession)
  const statuses = useChatStore((state) => state.allSessionStatuses)
  const capabilities = useCapabilitiesStore((state) => state.capabilities)
  const health = useHealthStore((state) => state.health)
  const setFrontend = useFrontendStore((state) => state.setFrontend)

  useEffect(() => {
    setMobileOpen(false)
  }, [location.key])

  useEffect(() => {
    if (!isMobile) setMobileOpen(false)
  }, [isMobile])

  const hasFeature = (name?: string) => {
    if (!name) return true
    if (!capabilities) return name !== 'cowork'
    const cfg = capabilities.features?.[name]
    return !cfg || cfg.enabled !== false
  }

  const isActive = (to: string) =>
    to === '/' ? location.pathname === '/' : location.pathname === to || location.pathname.startsWith(`${to}/`)

  const recentSessions = useMemo(() => sessions.slice(0, 14), [sessions])
  const asideRef = useRef<HTMLElement | null>(null)
  const pillRef = useRef<HTMLSpanElement | null>(null)
  const pillCtrlRef = useRef<NavPillController | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!isMobile || !mobileOpen) return
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setMobileOpen(false)
        triggerRef.current?.focus()
      }
      if (event.key !== 'Tab') return
      const buttons = Array.from(asideRef.current?.querySelectorAll<HTMLElement>('a[href],button:not(:disabled)') ?? [])
      const first = buttons[0]
      const last = buttons.at(-1)
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!asideRef.current?.contains(document.activeElement) || (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault()
        first?.focus()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [isMobile, mobileOpen])

  useLayoutEffect(() => {
    if (!asideRef.current || !pillRef.current) return
    const ctrl = createNavPillController(asideRef.current, pillRef.current)
    pillCtrlRef.current = ctrl
    return () => { ctrl.dispose(); pillCtrlRef.current = null }
  }, [])

  useLayoutEffect(() => {
    pillCtrlRef.current?.sync(true)
  }, [location.pathname])
  useLayoutEffect(() => { pillCtrlRef.current?.sync(false) }, [collapsed, mode])
  const anyStreaming = useMemo(
    () => Object.values(statuses).some((status) => status.isStreaming),
    [statuses],
  )

  const dismissNavigation = () => {
    setMobileOpen(false)
    if (isMobile && mobileOpen) triggerRef.current?.focus()
  }

  const createChat = async () => {
    await startNewSession()
    dismissNavigation()
    if (location.pathname !== '/') void navigate('/')
  }

  const openSession = async (id: string) => {
    if (id !== sessionId) await switchSession(id)
    if (useSessionStore.getState().sessionId !== id) return
    dismissNavigation()
    if (location.pathname !== '/') void navigate('/')
  }

  const openDrawer = () => {
    dismissNavigation()
    onToggleSessions()
  }

  const openPalette = () => {
    dismissNavigation()
    onOpenPalette()
  }

  return (
    <div className="kanna-sidebar-root">
      <button
        ref={triggerRef}
        type="button"
        className="kanna-mobile-trigger"
        aria-label="打开导航"
        aria-controls="kanna-primary-navigation"
        aria-expanded={mobileOpen}
        onClick={() => setMobileOpen(true)}
      >
        <PanelLeftOpen className="size-4" aria-hidden />
      </button>

      <div
        className="kanna-mobile-backdrop"
        data-open={mobileOpen ? 'true' : 'false'}
        aria-hidden="true"
        onClick={dismissNavigation}
      />

      <aside
        ref={asideRef}
        id="kanna-primary-navigation"
        className="kanna-sidebar"
        role={isMobile ? 'dialog' : undefined}
        aria-modal={isMobile && mobileOpen ? true : undefined}
        data-collapsed={collapsed ? 'true' : 'false'}
        data-mobile-open={mobileOpen ? 'true' : 'false'}
        aria-hidden={isMobile && !mobileOpen ? true : undefined}
        aria-label="主导航"
        inert={isMobile && !mobileOpen ? true : undefined}
        onClick={(event) => {
          if (isMobile && (event.target as Element).closest('a')) dismissNavigation()
        }}
      >
        <header className="kanna-sidebar-head">
          <NavLink
            to="/"
            className="kanna-brand"
            aria-label="Maxma 首页"
            onClick={dismissNavigation}
          >
            <span className="kanna-brand-mark" aria-hidden="true">
              <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3.5 12V4.5l4.5 4 4.5-4V12" />
              </svg>
            </span>
            {!collapsed && <span className="kanna-brand-word">MAXMA</span>}
          </NavLink>
          {isMobile && (
            <button
              ref={closeRef}
              type="button"
              className="kanna-icon-btn"
              aria-label="关闭导航"
              onClick={dismissNavigation}
            >
              <X className="size-4" aria-hidden />
            </button>
          )}
        </header>

        <span ref={pillRef} className="kanna-nav-active-pill kanna-shared-pill" aria-hidden="true" />

        <div className="kanna-sidebar-scroll">
          <button
            type="button"
            className="kanna-new-chat"
            aria-label="新对话"
            title={collapsed ? '新对话' : undefined}
            onClick={() => void createChat()}
          >
            <Plus className="size-4 shrink-0" aria-hidden />
            {!collapsed && (
              <>
                <span>新对话</span>
                <kbd>Ctrl N</kbd>
              </>
            )}
          </button>

          <button
            type="button"
            className="kanna-search kanna-nav-row"
            onClick={openPalette}
            onPointerEnter={() => { void preloadGlobalCommandPalette() }}
            onFocus={() => { void preloadGlobalCommandPalette() }}
            aria-label="打开命令面板"
            title={collapsed ? '搜索或跳转' : undefined}
          >
            <Search className="size-3.5 shrink-0" aria-hidden />
            {!collapsed && <><span>搜索或跳转</span><kbd>Ctrl K</kbd></>}
          </button>

          <nav className="kanna-section" aria-label="会话与任务">
            {!collapsed && <span className="kanna-section-label" aria-hidden>会话与任务</span>}
            <KannaNavRow to="/" label="当前会话" icon={MessageSquare} active={isActive('/')} collapsed={collapsed} />
            <button type="button" className="kanna-nav-row" aria-label="会话列表" title="全部会话" onClick={openDrawer}>
              <History className="size-4 shrink-0" aria-hidden />
              {!collapsed && <span className="truncate">全部会话</span>}
            </button>
            {hasFeature('cowork') && (
              <KannaNavRow to="/cowork" label="项目任务" icon={ClipboardList} active={isActive('/cowork')} collapsed={collapsed} />
            )}
            {workspace.map(({ id, label, icon: Icon, active, activate, preload }) => (
              <button
                key={id} type="button" className={cn('kanna-nav-row', active && 'is-workspace-active')}
                aria-label={label} aria-current={active ? 'location' : undefined} title={collapsed ? label : undefined}
                onFocus={preload} onPointerEnter={preload}
                onClick={() => { dismissNavigation(); activate() }}
              >
                <Icon className="size-4 shrink-0" aria-hidden />
                {!collapsed && <span className="truncate">{label}</span>}
              </button>
            ))}
          </nav>

          {!collapsed && (
            <section className="kanna-section" aria-label="最近对话">
              <div className="kanna-section-head">
                <span className="kanna-section-label">最近对话</span>
              </div>
              {recentSessions.length === 0 && <p className="kanna-empty-note">还没有对话</p>}
              <div className="kanna-session-list">
                {recentSessions.map((session) => {
                  const active = session.session_id === sessionId
                  const status = statuses[session.session_id]
                  const signal = sessionTabSignal(status)
                  const title = sessionTitle(session)
                  const when = formatSessionWhen(sessionWhen(session))
                  return (
                    <button
                      key={session.session_id}
                      type="button"
                      className={cn('kanna-session-row', active && 'is-active')}
                      aria-current={active && isActive('/') ? 'true' : undefined}
                      title={[title, signal.dotLabel].filter(Boolean).join(' · ')}
                      onClick={() => void openSession(session.session_id)}
                    >
                      {signal.dotTone ? (
                        <StatusDot
                          tone={signal.dotTone}
                          pulse={signal.dotTone === 'primary'}
                          label={signal.dotLabel ?? undefined}
                        />
                      ) : (
                        <span className="kanna-session-bullet" aria-hidden="true" />
                      )}
                      <span className="kanna-session-title">{title}</span>
                      {when && <span className="kanna-session-time">{when}</span>}
                    </button>
                  )
                })}
              </div>
            </section>
          )}

          <nav className="kanna-section" aria-label="模型与工具">
            {!collapsed && <span className="kanna-section-label" aria-hidden>模型与工具</span>}
            <KannaNavRow to="/providers" label="模型" icon={Cpu} active={isActive('/providers')} collapsed={collapsed} />
            {hasFeature('memory') && (
              <KannaNavRow
                to="/memory"
                label="记忆与偏好"
                icon={Brain}
                active={isActive('/memory') || isActive('/evolution')}
                collapsed={collapsed}
              />
            )}
            <KannaNavRow to="/extensions" label="工具与扩展" icon={Blocks} active={isActive('/extensions')} collapsed={collapsed} />
            {hasFeature('plugins') && (
              <KannaNavRow to="/plugins" label="插件" icon={Puzzle} active={isActive('/plugins')} collapsed={collapsed} />
            )}
          </nav>
        </div>

        <footer className="kanna-sidebar-foot">
          {!collapsed && (
            <div className="kanna-connection">
              <StatusDot tone={health ? 'success' : 'muted'} pulse={anyStreaming} />
              <span>{anyStreaming ? '正在生成' : health ? '已连接' : '连接中'}</span>
              {anyStreaming && <span className="kanna-live-mark">LIVE</span>}
            </div>
          )}
          <KannaNavRow to="/settings" label="设置" icon={Settings2} active={isActive('/settings')} collapsed={collapsed} />
          <button
            type="button"
            className="kanna-nav-row"
            aria-label="切换到经典界面"
            title={collapsed ? '经典界面' : undefined}
            onClick={() => void setFrontend('classic')}
          >
            <LayoutTemplate className="size-4 shrink-0" aria-hidden />
            {!collapsed && (
              <>
                <span className="truncate">经典界面</span>
                <span className="kanna-short-tag">回退</span>
              </>
            )}
          </button>
          {!isMobile && (
            <button
              type="button"
              className="kanna-nav-row kanna-collapse-row"
              aria-expanded={!collapsed}
              aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
              title={collapsed ? '展开侧栏' : '收起侧栏'}
              onClick={toggleCollapsed}
            >
              {collapsed ? <PanelLeftOpen className="size-4 shrink-0" aria-hidden /> : <PanelLeftClose className="size-4 shrink-0" aria-hidden />}
              {!collapsed && <span className="truncate">收起侧栏</span>}
            </button>
          )}
        </footer>
      </aside>
    </div>
  )
}
