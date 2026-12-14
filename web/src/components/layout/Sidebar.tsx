import { NavLink, useLocation } from 'react-router-dom'
import { MessageSquare, Cpu, Brain, Compass, BarChart3, Blocks, Puzzle, Activity, Settings2, PanelLeft, Moon, ClipboardList, Search } from 'lucide-react'
import { useCapabilitiesStore } from '@/stores/capabilities'
import { useChatStore } from '@/stores/chat'
import { cn } from '@/lib/utils'
import { focusRing, interactive } from '@/lib/ui'
import { StatusDot } from '@/components/ui/status-dot'
import { useScrollFade } from '@/lib/useScrollFade'

export interface NavItem { to: string; label: string; icon: typeof MessageSquare; feature?: string }
export interface NavGroup { key: string; label: string; items: NavItem[] }

/** Sidebar and the global command palette read the same navigation model. */
export const NAV_GROUPS: NavGroup[] = [
  {
    key: 'work', label: '工作', items: [
      { to: '/', label: '对话', icon: MessageSquare },
      { to: '/cowork', label: '任务', icon: ClipboardList, feature: 'cowork' },
      { to: '/providers', label: '模型', icon: Cpu },
      { to: '/memory', label: '记忆', icon: Brain, feature: 'memory' },
      { to: '/evolution', label: '偏好', icon: Compass, feature: 'memory' },
    ],
  },
  {
    key: 'tools', label: '工具', items: [
      { to: '/metrics', label: '运行指标', icon: BarChart3 },
      { to: '/extensions', label: '工具与扩展', icon: Blocks },
      { to: '/plugins', label: '插件', icon: Puzzle, feature: 'plugins' },
      { to: '/activity', label: '活动', icon: Activity },
    ],
  },
]

/** 一行导航。三处（工作/工具/系统）原本各手写一遍同样的类串，改一次要改三处。 */
function NavRow({ to, label, icon: Icon, active, trailing }: {
  to: string
  label: string
  icon: typeof MessageSquare
  active: boolean
  trailing?: React.ReactNode
}) {
  return (
    <NavLink
      to={to}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group relative flex items-center gap-2.5 px-4 density-row text-ui',
        interactive, focusRing,
        active
          ? 'text-[var(--link)]'
          : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground',
      )}
    >
      {/* The one state: a line of ink down the left edge of where you are.
          Hover gets a fainter one, so the row answers before it is pressed. */}
      <span
        aria-hidden="true"
        className={cn(
          'absolute inset-y-1.5 left-0 w-0.5 bg-[var(--clash-fill,var(--clash,var(--brand)))]',
          interactive,
          active ? 'opacity-100' : 'opacity-0 group-hover:opacity-30',
        )}
      />
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{label}</span>
      {trailing}
    </NavLink>
  )
}

export function Sidebar({ onToggleSessions, onOpenPalette }: { onToggleSessions: () => void; onOpenPalette: () => void }) {
  const capabilities = useCapabilitiesStore((s) => s.capabilities)
  const channels = useChatStore((s) => s.channels)
  const version = useChatStore((s) => s.version)
  void version
  const hasStreaming = Array.from(channels.values()).some((c) => c.isStreaming)
  const location = useLocation()
  const navScrollRef = useScrollFade<HTMLElement>()

  const hasFeature = (name?: string) => {
    if (!name) return true
    // 清单未加载时，既有入口乐观放行（与旧 Dock 一致）；Cowork 需等清单确认，
    // 避免 MAXMA_COWORK=0 时先闪出一个实际不可用的“任务”入口。
    if (!capabilities) return name !== 'cowork'
    const cfg = capabilities.features?.[name]
    return !cfg || cfg.enabled !== false
  }

  const visibleGroups = NAV_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((i) => hasFeature(i.feature)) }))
    .filter((g) => g.items.length > 0)

  const isActive = (to: string) => to === '/' ? location.pathname === '/' : location.pathname === to || location.pathname.startsWith(`${to}/`)

  return (
    <aside className="flex h-full w-[232px] shrink-0 flex-col border-r border-[var(--nd-rule)] bg-background" aria-label="主导航">
      <div className="flex h-16 items-center gap-2.5 border-b border-[var(--nd-rule)] px-4">
        {/* The mark, not a placeholder square: the ink of the brand, a stroke
            that reads as an M at 24px and as a glyph at 16px. */}
        <div className="nd-mark flex size-7 shrink-0 items-center justify-center">
          <svg viewBox="0 0 16 16" className="size-3.5 text-brand" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
            <path d="M3.5 12V4.5l4.5 4 4.5-4V12" />
          </svg>
        </div>
        <span className="font-heading text-section font-semibold tracking-[-0.02em]">Maxma</span>
      </div>

      <nav ref={navScrollRef} className="flex flex-col flex-1 density-stack overflow-y-auto scrollbar-thin scroll-fade px-0 py-4" aria-label="页面导航">
        {visibleGroups.map((group) => (
          <div key={group.key} role="group" aria-label={group.label}>
            <p className="px-4 pb-1.5 font-mono text-micro text-muted-foreground">{group.label}</p>
            <div className="flex flex-col">
              {group.items.map((item) => (
                <NavRow
                  key={item.to}
                  to={item.to}
                  label={item.label}
                  icon={item.icon}
                  active={isActive(item.to)}
                  trailing={item.to === '/' && hasStreaming
                    ? <StatusDot className="ml-auto" tone="primary" pulse label="正在生成" />
                    : null}
                />
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className="flex flex-col border-t border-[var(--nd-rule-strong)] py-3" role="group" aria-label="系统">
        <p className="px-4 pb-1.5 font-mono text-micro text-muted-foreground">系统</p>
        <button
          type="button"
          onClick={onOpenPalette}
          aria-label="打开命令面板"
          aria-keyshortcuts="Control+K Meta+K"
          title="命令面板（Ctrl/⌘+K）"
          className={cn(
            'flex items-center gap-2.5 px-4 py-2 text-left text-ui text-muted-foreground',
            interactive, focusRing,
            'hover:bg-foreground/[0.04] hover:text-foreground',
          )}
        >
          <Search className="size-3.5 shrink-0" />
          <span className="truncate">命令</span>
          <kbd className="ml-auto shrink-0 font-mono text-micro text-muted-foreground/70">Ctrl K</kbd>
        </button>
        {/* 会话不是路由，是一个抽屉，所以它不是一个 NavRow：同样的形状，
            同样的焦点环，只是没有“当前页”。 */}
        <button
          type="button"
          onClick={onToggleSessions}
          aria-label="会话列表"
          className={cn(
            'flex items-center gap-2.5 px-4 py-2 text-left text-ui text-muted-foreground',
            interactive, focusRing,
            'hover:bg-foreground/[0.04] hover:text-foreground',
          )}
        >
          <PanelLeft className="size-3.5 shrink-0" />
          <span className="truncate">会话</span>
        </button>
        <NavRow to="/settings" label="设置" icon={Settings2} active={isActive('/settings')} />
        <NavRow to="/appearance" label="外观" icon={Moon} active={isActive('/appearance')} />
      </div>
    </aside>
  )
}
