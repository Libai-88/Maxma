import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Check, Search, X, type LucideIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { trapTabKey, useFocusReturn, usePresence } from '@/components/ui/presence'
import { cn } from '@/lib/utils'
import type { WorkbenchTab } from '@/types/workbench'
import type { WorkbenchPaneGroup, WorkbenchPaneMeta } from './panes'

export interface PaletteCommand {
  id: string
  label: string
  hint: string
  icon: LucideIcon
  run: () => void
}

export function CommandPalette({
  open,
  commands,
  onClose,
}: {
  open: boolean
  commands: PaletteCommand[]
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const { mounted, state } = usePresence(open, 140)
  useFocusReturn(open, rootRef)
  const filtered = commands.filter((command) =>
    `${command.label} ${command.hint}`.toLowerCase().includes(query.trim().toLowerCase()),
  )

  useEffect(() => {
    if (!open) return
    setQuery('')
    setIndex(0)
  }, [open])

  useEffect(() => {
    setIndex(0)
  }, [query])

  useEffect(() => {
    if (!open || !mounted) return
    inputRef.current?.focus()
  }, [open, mounted])

  const choose = (command: PaletteCommand | undefined) => {
    if (!command) return
    onClose()
    command.run()
  }

  const keyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (filtered.length) setIndex((current) => (current + 1) % filtered.length)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (filtered.length) setIndex((current) => (current - 1 + filtered.length) % filtered.length)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      choose(filtered[index])
    }
  }

  if (!mounted) return null

  return (
    <div
      ref={rootRef}
      className="motion-presence fixed inset-0 z-[80] flex items-start justify-center bg-background/60 px-4 pt-[16vh] backdrop-blur-sm"
      data-presence-state={state}
      onPointerDown={onClose}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
          return
        }
        trapTabKey(event, rootRef.current)
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        className="motion-presence-pop w-[min(440px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-border bg-popover text-foreground elev-3"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={keyDown}
            aria-label="搜索命令"
            aria-controls="workbench-command-list"
            placeholder="输入命令…"
            className="h-6 min-w-0 flex-1 bg-transparent text-caption outline-none placeholder:text-muted-foreground"
          />
          <kbd className="rounded-sm border border-border px-2 py-1.5 text-micro text-muted-foreground">Esc</kbd>
        </div>
        <div id="workbench-command-list" role="listbox" className="max-h-72 overflow-y-auto scrollbar-thin p-1">
          {filtered.length === 0 && <p className="px-3 py-6 text-center text-micro text-muted-foreground">没有匹配的命令</p>}
          {filtered.map((command, itemIndex) => {
            const Icon = command.icon
            return (
              <button
                key={command.id}
                type="button"
                role="option"
                aria-selected={itemIndex === index}
                onMouseEnter={() => setIndex(itemIndex)}
                onClick={() => choose(command)}
                className={cn(
                  'flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left text-caption',
                  itemIndex === index ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{command.label}</span>
                </span>
                <span className="shrink-0 text-micro text-muted-foreground">{command.hint}</span>
              </button>
            )
          })}
        </div>
        <div className="border-t border-border px-3 py-1.5 text-micro text-muted-foreground">↑↓ 选择 · Enter 执行 · Esc 关闭</div>
      </div>
    </div>
  )
}

export type PaneGroup = {
  id: WorkbenchPaneGroup
  label: string
  panes: WorkbenchPaneMeta[]
}

export type PickerSource = 'switch' | 'add'

export function PanePicker({
  open,
  groups,
  activeTab,
  source,
  onSelect,
  onClose,
}: {
  open: boolean
  groups: PaneGroup[]
  activeTab: WorkbenchTab
  source: PickerSource
  onSelect: (tab: WorkbenchTab) => void
  onClose: () => void
}) {
  const firstItemRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const { mounted, state } = usePresence(open, 140)
  useFocusReturn(open, dialogRef)

  useEffect(() => {
    if (!open || !mounted) return
    firstItemRef.current?.focus()
  }, [open, mounted])

  const keyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    trapTabKey(event, dialogRef.current)
  }

  if (!mounted) return null

  return (
    <>
      <div
        className="motion-presence fixed inset-0 z-40"
        data-presence-state={state}
        aria-hidden="true"
        onPointerDown={onClose}
      />
      <div
        ref={dialogRef}
        id="workbench-pane-picker"
        role="dialog"
        aria-label="工作台面板"
        data-presence-state={state}
        className="motion-presence motion-presence-pop absolute inset-x-2 top-full z-50 mt-1 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground elev-3"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={keyDown}
      >
        <div className="border-b border-border px-3 py-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-caption font-medium">{source === 'add' ? '打开面板' : '切换面板'}</p>
              <p className="mt-0.5 text-micro text-muted-foreground">按用途分组；关闭页签图标即停止并卸载面板</p>
            </div>
            <Button variant="ghost" size="icon-sm" className="-mr-1 -mt-1 shrink-0" aria-label="关闭面板列表" onClick={onClose}>
              <X className="size-3.5" />
            </Button>
          </div>
        </div>
        <div className="max-h-[min(540px,calc(100dvh-220px))] overflow-y-auto scrollbar-thin p-1.5">
          {groups.map((group, groupIndex) => (
            <div key={group.id} role="group" aria-labelledby={`workbench-pane-group-${group.id}`}>
              <div
                id={`workbench-pane-group-${group.id}`}
                className={cn(
                  'px-2 pb-1 text-micro font-medium text-muted-foreground',
                  groupIndex === 0 ? 'pt-1' : 'pt-3',
                )}
              >
                {group.label}
              </div>
              {group.panes.map((pane, paneIndex) => {
                const PaneIcon = pane.icon
                const active = pane.id === activeTab
                return (
                  <button
                    key={pane.id}
                    ref={groupIndex === 0 && paneIndex === 0 ? firstItemRef : undefined}
                    type="button"
                    data-workbench-pane={pane.id}
                    aria-label={`${active ? '当前面板' : '打开面板'}：${pane.label}`}
                    aria-current={active ? 'page' : undefined}
                    onPointerEnter={() => void pane.load()}
                    onFocus={() => void pane.load()}
                    onClick={() => onSelect(pane.id)}
                    className={cn(
                      'flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left outline-none transition-colors',
                      'focus-visible:ring-2 focus-visible:ring-ring',
                      active ? 'bg-secondary text-secondary-foreground' : 'hover:bg-accent/60',
                    )}
                  >
                    <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-background/60">
                      <PaneIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-caption font-medium">{pane.label}</span>
                      <span className="mt-0.5 block text-micro leading-relaxed text-muted-foreground">{pane.summary}</span>
                    </span>
                    {active && <Check className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        <div className="border-t border-border px-3 py-1.5 text-micro text-muted-foreground">Tab 浏览 · Esc 关闭</div>
      </div>
    </>
  )
}
