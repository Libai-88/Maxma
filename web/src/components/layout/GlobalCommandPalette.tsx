import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Activity,
  ArrowDownLeft,
  BarChart3,
  Blocks,
  Brain,
  Compass,
  Cpu,
  HelpCircle,
  Layers,
  LayoutTemplate,
  Lock,
  MessageSquare,
  Moon,
  PanelLeft,
  Palette,
  Plus,
  Puzzle,
  Search,
  Settings2,
  Shuffle,
  SquarePen,
  ClipboardList,
  Share2,
  UserRound,
  X,
} from 'lucide-react'

import { useCapabilitiesStore } from '@/stores/capabilities'
import { useFrontendStore } from '@/stores/frontend'
import { useFocusReturn, usePresence } from '@/components/ui/presence'
import { useAutoAnimate } from '@formkit/auto-animate/react'
import { moveCursor } from '@/lib/listCursor'
import { parseRecents, pushRecent, withRecents } from '@/lib/commandRecents'
import { focusComposer } from '@/lib/newSession'
import { startNewSession } from '@/lib/sessionIntent'
import { safeGetItem, safeSetItem } from '@/lib/storage'
import { readStoredTheme, setTheme, themeId, getThemeFamily } from '@/lib/theme'
import { buildThemeCommands, nextFamilyTheme, pickRandomTheme } from '@/lib/themeGallery'

/** 最近用过的命令存在本机：面板重新打开时，先给出去过的地方。 */
const RECENTS_KEY = 'maxmahere.command-recents.v1'

interface LauncherCommand {
  id: string
  label: string
  hint: string
  group: string
  icon: typeof Search
  feature?: string
  run: () => void
}

function ticketTone(command: LauncherCommand | undefined) {
  if (command?.icon === Palette || command?.icon === Moon || command?.icon === Shuffle) return 'coral'
  if (command && PAGE_COMMANDS.some((page) => page.id === command.id)) return 'blue'
  return 'amber'
}

const PAGE_COMMANDS: Array<Omit<LauncherCommand, 'run'> & { to: string }> = [
  { id: 'chat', label: '对话', hint: '回到当前对话', group: '工作', icon: MessageSquare, to: '/' },
  { id: 'cowork', label: '项目任务', hint: '项目级任务与执行计划', group: '工作', icon: ClipboardList, to: '/cowork', feature: 'cowork' },
  { id: 'providers', label: '模型', hint: '渠道、路由与密钥', group: '工作', icon: Cpu, to: '/providers' },
  { id: 'memory', label: '记忆', hint: '人格、项目与会话事实', group: '工作', icon: Brain, to: '/memory', feature: 'memory' },
  { id: 'soul', label: '角色设定', hint: '人格档案与激活', group: '工作', icon: UserRound, to: '/soul', feature: 'memory' },
  { id: 'evolution', label: '偏好', hint: '行为规则与自进化', group: '工作', icon: Compass, to: '/evolution', feature: 'memory' },
  { id: 'metrics', label: '运行指标', hint: '延迟、状态码与错误', group: '工具', icon: BarChart3, to: '/metrics' },
  { id: 'extensions', label: '工具与扩展', hint: '工具、Skills、MCP 与用户扩展', group: '工具', icon: Blocks, to: '/extensions' },
  { id: 'plugins', label: '插件', hint: '安装、启停与卸载', group: '工具', icon: Puzzle, to: '/plugins', feature: 'plugins' },
  { id: 'activity', label: '活动', hint: '实时的事件流', group: '工具', icon: Activity, to: '/activity' },
  // 协作与角色设定此前只在路由表里存在：侧栏和命令面板都没入口，等于不存在。
  { id: 'collab', label: '协作', hint: '分享链接、快照与恢复', group: '工具', icon: Share2, to: '/collab', feature: 'collab' },
  { id: 'capabilities', label: '能力清单', hint: '系统规模与工具目录', group: '系统', icon: Layers, to: '/capabilities' },
  { id: 'privacy', label: '隐私', hint: '本地数据与审计', group: '系统', icon: Lock, to: '/privacy' },
  { id: 'settings', label: '设置', hint: '运行参数与维护', group: '系统', icon: Settings2, to: '/settings' },
  { id: 'appearance', label: '外观', hint: '主题、密度与阅读皮肤', group: '系统', icon: Moon, to: '/appearance' },
  { id: 'help', label: '帮助', hint: '能力边界与对比', group: '系统', icon: HelpCircle, to: '/help' },
]

function isFeatureAvailable(
  feature: string | undefined,
  capabilities: ReturnType<typeof useCapabilitiesStore.getState>['capabilities'],
): boolean {
  if (!feature) return true
  if (!capabilities) return feature !== 'cowork'
  const cfg = capabilities.features?.[feature]
  return !cfg || cfg.enabled !== false
}

const CommandOptionRow = memo(function CommandOptionRow({
  command,
  commandIndex,
  selected,
  onHover,
  onChoose,
}: {
  command: LauncherCommand
  commandIndex: number
  selected: boolean
  onHover: (index: number) => void
  onChoose: (command: LauncherCommand) => void
}) {
  const Icon = command.icon
  return (
    <button
      key={command.id}
      type="button"
      role="option"
      tabIndex={-1}
      id={`command-${command.id}`}
      aria-selected={selected}
      data-command-index={commandIndex}
      onMouseEnter={() => onHover(commandIndex)}
      onClick={() => onChoose(command)}
      className="command-index-option"
    >
      <Icon className="size-4" aria-hidden />
      <span className="command-index-option-label">{command.label}</span>
      <span className="command-index-option-hint">{command.hint}</span>
      <ArrowDownLeft className="command-index-option-arrow size-3.5" aria-hidden />
    </button>
  )
})

const CommandGroup = memo(function CommandGroup({
  group,
  entries,
  activeIndex,
  onHover,
  onChoose,
}: {
  group: string
  entries: Array<{ command: LauncherCommand; commandIndex: number }>
  activeIndex: number
  onHover: (index: number) => void
  onChoose: (command: LauncherCommand) => void
}) {
  const [groupRef, setGroupAnimate] = useAutoAnimate<HTMLDivElement>({ duration: 150, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  useEffect(() => { setGroupAnimate(!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) }, [setGroupAnimate])
  return (
    <div ref={groupRef} role="group" aria-label={group}>
      <div className="command-index-group">{group}</div>
      {entries.map(({ command, commandIndex }) => (
        <CommandOptionRow
          key={command.id}
          command={command}
          commandIndex={commandIndex}
          selected={commandIndex === activeIndex}
          onHover={onHover}
          onChoose={onChoose}
        />
      ))}
    </div>
  )
})

export function GlobalCommandPalette({
  open,
  onClose,
  onOpenSessions,
}: {
  open: boolean
  onClose: () => void
  onOpenSessions: () => void
}) {
  const navigate = useNavigate()
  const capabilities = useCapabilitiesStore((state) => state.capabilities)
  const frontend = useFrontendStore((state) => state.frontend)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [recents, setRecents] = useState<string[]>(() => parseRecents(safeGetItem(RECENTS_KEY)))
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [autoListRef, setAutoListEnabled] = useAutoAnimate<HTMLDivElement>({ duration: 150, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  const setListRefs = useCallback((node: HTMLDivElement | null) => {
    listRef.current = node
    autoListRef(node)
  }, [autoListRef])
  useEffect(() => { setAutoListEnabled(!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) }, [setAutoListEnabled])
  const rootRef = useRef<HTMLDivElement>(null)
  const { mounted, state } = usePresence(open, 200)
  useFocusReturn(open, rootRef)

  const commands: LauncherCommand[] = useMemo(() => [
    {
      id: 'new-session',
      label: '新建会话',
      hint: 'Ctrl N',
      group: '快捷操作',
      icon: Plus,
      run: () => {
        // 空会话复用 / 满额解释都在 sessionIntent 一处，和标签栏、抽屉、Ctrl+N 同步。
        void startNewSession().then(() => { void navigate('/') })
      },
    },
    {
      id: 'focus-composer',
      label: '回到输入框',
      hint: 'Ctrl L',
      group: '快捷操作',
      icon: SquarePen,
      run: () => {
        void navigate('/')
        focusComposer()
      },
    },
    {
      id: 'sessions',
      label: '打开会话列表',
      hint: '浏览全部对话',
      group: '快捷操作',
      icon: PanelLeft,
      run: onOpenSessions,
    },
    {
      id: 'switch-frontend',
      label: frontend === 'kanna' ? '切换到经典界面' : '切换到 Kanna 界面',
      hint: frontend === 'kanna' ? '立即回退现有稳定界面' : '轻量阅读布局与悬浮输入区',
      group: '快捷操作',
      icon: LayoutTemplate,
      run: () => {
        void useFrontendStore.getState().setFrontend(frontend === 'kanna' ? 'classic' : 'kanna')
      },
    },
    {
      id: 'cycle-theme',
      label: '切换下一套主题',
      hint: 'Alt T · 保持明暗',
      group: '快捷操作',
      icon: Palette,
      run: () => setTheme(nextFamilyTheme(readStoredTheme())),
    },
    {
      id: 'toggle-theme-mode',
      label: '切换浅色 / 深色模式',
      hint: '保留当前配色家族',
      group: '快捷操作',
      icon: Moon,
      run: () => {
        const current = readStoredTheme()
        setTheme(themeId(getThemeFamily(current), current.endsWith('-dark') ? 'light' : 'dark'))
      },
    },
    {
      id: 'random-theme',
      label: '随机抽一套新主题',
      hint: '避开当前家族 · 保持明暗',
      group: '快捷操作',
      icon: Shuffle,
      run: () => setTheme(pickRandomTheme(readStoredTheme())),
    },
    ...PAGE_COMMANDS.filter((command) => isFeatureAvailable(command.feature, capabilities)).map((command) => ({
      ...command,
      group: command.group,
      run: () => { void navigate(command.to) },
    })),
    ...buildThemeCommands().map((command) => ({
      id: command.id,
      label: command.label,
      hint: command.hint,
      group: command.group,
      icon: Palette,
      run: () => setTheme(command.theme),
    })),
  ], [capabilities, frontend, navigate, onOpenSessions])

  // 输入框走紧急更新（即时上字），列表过滤走 deferredQuery 非阻塞并发渲染：消除打字时的 100ms+ 长帧。
  const deferredQuery = useDeferredValue(query)
  const normalized = deferredQuery.trim().toLowerCase()
  const display = useMemo(() => {
    const filtered = commands.filter((command) =>
      `${command.label} ${command.hint} ${command.group}`.toLowerCase().includes(normalized),
    )
    return normalized ? filtered : withRecents(filtered, recents)
  }, [commands, normalized, recents])
  // 未输入关键词时按 Spotlight 习惯只挂载头部候选（默认 24 条），减少首次挂载与每次状态更新的 DOM 规模；
  // 一旦输入关键词仍在全量 commands 中过滤，键盘索引统一基于 visibleDisplay。
  const visibleDisplay = useMemo(() => (normalized ? display : display.slice(0, 24)), [display, normalized])
  const activeIndex = visibleDisplay.length ? Math.min(index, visibleDisplay.length - 1) : 0
  const selected = visibleDisplay[activeIndex]
  const SelectedIcon = selected?.icon
  const pendingQuery = query.trim().toLowerCase() !== normalized
  const visibleGroups = useMemo(() => Array.from(new Set(visibleDisplay.map((command) => command.group))), [visibleDisplay])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setIndex(0)
  }, [open])

  useEffect(() => {
    if (!open || state !== 'open') return
    inputRef.current?.focus({ preventScroll: true })
  }, [open, state])

  useEffect(() => {
    setIndex(0)
  }, [query])

  useEffect(() => {
    const item = listRef.current?.querySelector<HTMLElement>(`[data-command-index="${index}"]`)
    item?.scrollIntoView({ block: 'nearest' })
  }, [index])

  const choose = useCallback((command: LauncherCommand | undefined) => {
    if (!command) return
    const next = pushRecent(recents, command.id)
    setRecents(next)
    safeSetItem(RECENTS_KEY, JSON.stringify(next))
    onClose()
    command.run()
  }, [recents, onClose])
  const handleHover = useCallback((i: number) => setIndex(i), [])

  if (!mounted) return null

  return (
    <div
      ref={rootRef}
      className="command-index-overlay motion-presence"
      data-presence-state={state}
      onPointerDown={onClose}
      inert={!open || state !== 'open'}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局命令面板"
        className="command-index motion-presence-pop"
        data-ticket-tone={ticketTone(selected)}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.stopPropagation()
            onClose()
          }
        }}
      >
        <header className="command-index-header">
          <h2>命令面板</h2>
          <button type="button" tabIndex={-1} className="command-index-close" aria-label="关闭命令面板" onClick={onClose}>
            <kbd>Esc</kbd><X className="size-4" aria-hidden />
          </button>
        </header>
        <div className="command-index-search">
          <Search className="size-5 shrink-0" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                if (visibleDisplay.length) setIndex((activeIndex + 1) % visibleDisplay.length)
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                if (visibleDisplay.length) setIndex((activeIndex - 1 + visibleDisplay.length) % visibleDisplay.length)
              } else if (event.key === 'Tab') {
                // 模态面板里的 Tab 不再把人带出面板：它和 ↑↓ 一样在候选之间走。
                // 以前 Tab 会一路跑到底下的页面，面板还开着、焦点已经跑到后面去了。
                event.preventDefault()
                if (visibleDisplay.length) setIndex(moveCursor(activeIndex, event.shiftKey ? -1 : 1, visibleDisplay.length))
              } else if (event.key === 'Enter') {
                event.preventDefault()
                if (!pendingQuery) choose(selected)
              }
            }}
            aria-label="搜索页面或操作"
            role="combobox"
            aria-expanded="true"
            aria-controls="global-command-list"
            aria-activedescendant={visibleDisplay[activeIndex] ? `command-${visibleDisplay[activeIndex].id}` : undefined}
            placeholder="搜索页面或操作…"
            className="command-index-input"
          />
        </div>

        <div className="command-index-body">
          <div ref={setListRefs} id="global-command-list" role="listbox" aria-label="可用命令" aria-busy={pendingQuery} className="command-index-list scrollbar-thin">
            {visibleDisplay.length === 0 ? (
              <p className="px-3 py-8 text-center text-meta text-muted-foreground">没有匹配的页面或操作</p>
            ) : (
              visibleGroups.map((group) => (
                <CommandGroup
                  key={group}
                  group={group}
                  entries={visibleDisplay
                    .map((command, commandIndex) => ({ command, commandIndex }))
                    .filter((entry) => entry.command.group === group)}
                  activeIndex={activeIndex}
                  onHover={handleHover}
                  onChoose={choose}
                />
              ))
            )}
          </div>
          <aside className="command-index-ticket" aria-label="选中的命令">
            {selected && SelectedIcon && (
              <div key={selected.id} className="command-index-ticket-content">
                <div className="command-index-ticket-symbol" aria-hidden="true"><SelectedIcon strokeWidth={1.45} /></div>
                <div className="command-index-ticket-copy">
                  <span>{selected.group}</span>
                  <h3>{selected.label}</h3>
                  <p>{selected.hint}</p>
                </div>
                <button
                  type="button"
                  tabIndex={-1}
                  disabled={pendingQuery}
                  className="command-index-ticket-enter"
                  onClick={() => choose(selected)}
                >
                  执行 <kbd>Enter</kbd>
                </button>
              </div>
            )}
          </aside>
        </div>

        <div className="command-index-footer">
          <span><kbd>↑↓</kbd> 或 <kbd>Tab</kbd> 选择 <kbd>Enter</kbd> 执行</span>
          <span>{normalized ? `匹配 ${visibleDisplay.length} 条` : `${commands.length} 条可搜索命令`}</span>
        </div>
      </div>
    </div>
  )
}
