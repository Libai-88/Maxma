/**
 * 可搜索的 pill 选择器（输入框底部那三枚里只有「模型」需要）。
 *
 * 为什么不复用下拉菜单：菜单的键盘模型是「条目之间移动」，而这里要先有一个能
 * 打字的搜索框。把输入框塞进菜单里会和 typeahead 抢键，所以换成 Popover + 自己
 * 维护高亮行；行为上仍是一个单选列表（`role="listbox"` + `option`）。
 */

import * as React from 'react'
import { Check, ChevronDown, ChevronRight, Search } from 'lucide-react'

import { cn } from '@/lib/utils'
import { safeGetItem, safeSetItem } from '@/lib/storage'
import { parseRecents, pushRecent } from '@/lib/commandRecents'
import type { ModelOption } from '@/lib/modelOptions'
import {
  MODEL_RECENTS_KEY,
  MODEL_RECENTS_LIMIT,
  buildPickerSections,
  flattenPickerRows,
  type PickerRow,
} from '@/lib/modelPicker'
import { Popover, PopoverContent, PopoverTrigger } from './popover'

export function SearchablePick({
  label,
  value,
  options,
  onValueChange,
  shown,
  triggerContent,
  title,
  quiet = false,
  placeholder = '搜索模型或渠道',
  footer,
  closeOnSelect = true,
}: {
  label: string
  value: string
  options: ModelOption[]
  onValueChange: (value: string) => void
  shown?: string
  /** Trigger body when one part (such as a status suffix) must stay untruncated. */
  triggerContent?: React.ReactNode
  title?: string
  quiet?: boolean
  placeholder?: string
  /** Optional controls kept inside the same popover, below the option list. */
  footer?: React.ReactNode
  /** Keep the popover open after choosing a model so related settings stay reachable. */
  closeOnSelect?: boolean
}) {
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const [index, setIndex] = React.useState(0)
  const [expanded, setExpanded] = React.useState<string[]>([])
  const [recents, setRecents] = React.useState<string[]>(() =>
    parseRecents(safeGetItem(MODEL_RECENTS_KEY), MODEL_RECENTS_LIMIT),
  )
  const listRef = React.useRef<HTMLDivElement>(null)
  const listboxId = React.useId()

  const sections = React.useMemo(
    () => buildPickerSections({ options, query, currentValue: value, recents, expanded }),
    [options, query, value, recents, expanded],
  )
  const rows = React.useMemo(() => flattenPickerRows(sections), [sections])

  // 行数变化（搜索、展开）后高亮不能停在越界的位置。
  React.useEffect(() => {
    setIndex((current) => (current >= rows.length ? Math.max(0, rows.length - 1) : current))
  }, [rows.length])

  React.useEffect(() => {
    if (!open) return
    setQuery('')
    setIndex(0)
  }, [open])

  // 高亮行跟着滚，键盘走到底也不会跑出可视区。
  React.useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row-index="${index}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [index, open])

  const choose = (row: Extract<PickerRow, { kind: 'option' }>) => {
    const next = pushRecent(recents, row.value, MODEL_RECENTS_LIMIT)
    setRecents(next)
    safeSetItem(MODEL_RECENTS_KEY, JSON.stringify(next))
    onValueChange(row.value)
    if (closeOnSelect) setOpen(false)
  }

  const activate = (row: PickerRow | undefined) => {
    if (!row) return
    if (row.kind === 'channel') {
      setExpanded((current) =>
        current.includes(row.group) ? current.filter((item) => item !== row.group) : [...current, row.group],
      )
      return
    }
    choose(row)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setIndex((current) => (rows.length === 0 ? 0 : (current + 1) % rows.length))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setIndex((current) => (rows.length === 0 ? 0 : (current - 1 + rows.length) % rows.length))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      activate(rows[index])
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
  }

  const displayText = shown ?? options.find((option) => option.value === value)?.label ?? value

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`${label}：${displayText}`}
        title={title}
        className={cn(
          'glass-held flex h-7 items-center gap-1 rounded-lg px-2 text-caption transition-colors duration-fast ease-standard outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/55 aria-expanded:text-foreground',
          quiet ? 'text-muted-foreground/60' : 'text-muted-foreground',
        )}
      >
        {triggerContent ? (
          <span className="flex min-w-0 max-w-56 items-center gap-1">{triggerContent}</span>
        ) : (
          <span className="max-w-56 truncate">
            {displayText}
          </span>
        )}
        <ChevronDown className="size-3 shrink-0 opacity-60" />
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-80 max-w-[calc(100vw-2rem)] gap-0 p-0">
        <div className="flex items-center gap-2 border-b border-border/70 px-2.5 py-2">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            role="combobox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={rows.length > 0 ? `${listboxId}-option-${index}` : undefined}
            value={query}
            onChange={(event) => { setQuery(event.target.value); setIndex(0) }}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            aria-label={placeholder}
            className="min-w-0 flex-1 bg-transparent text-ui outline-none placeholder:text-muted-foreground"
          />
          <span className="shrink-0 text-caption text-muted-foreground/70">{rows.length}</span>
        </div>
        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label={label}
          className="max-h-[min(46vh,18rem)] overflow-y-auto scrollbar-thin p-1.5"
        >
          {rows.length === 0 && (
            <p className="px-2 py-6 text-center text-meta text-muted-foreground">没有匹配的模型</p>
          )}
          {sections.map((section) => (
            <div key={section.key} role="group" aria-label={section.title}>
              {section.title && (
                <div className="flex items-center justify-between px-1.5 pt-1.5 pb-0.5">
                  <span className="text-caption text-muted-foreground/80">{section.title}</span>
                  {section.meta && <span className="text-caption text-muted-foreground/50">{section.meta}</span>}
                </div>
              )}
              {section.rows.map((row) => {
                const rowIndex = rows.indexOf(row)
                const active = rowIndex === index
                if (row.kind === 'channel') {
                  return (
                    <button
                      key={`ch:${row.group}`}
                      id={`${listboxId}-option-${rowIndex}`}
                      type="button"
                      tabIndex={-1}
                      data-row-index={rowIndex}
                      role="option"
                      aria-selected={false}
                      aria-expanded={row.expanded}
                      title={row.group || '未命名渠道'}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setIndex(rowIndex)}
                      onClick={() => activate(row)}
                      className={cn(
                        'flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-ui outline-none',
                        active ? 'bg-accent text-accent-foreground' : 'text-foreground',
                      )}
                    >
                      <ChevronRight className={cn('size-3 shrink-0 text-muted-foreground transition-transform duration-fast', row.expanded && 'rotate-90')} />
                      <span className="min-w-0 flex-1 truncate">{row.group || '未命名渠道'}</span>
                      <span className="shrink-0 text-caption text-muted-foreground">{row.count}</span>
                    </button>
                  )
                }
                return (
                  <button
                    key={row.value}
                    id={`${listboxId}-option-${rowIndex}`}
                    type="button"
                    tabIndex={-1}
                    data-row-index={rowIndex}
                    role="option"
                    aria-selected={row.selected}
                    title={row.label}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setIndex(rowIndex)}
                    onClick={() => choose(row)}
                    className={cn(
                      'flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-ui outline-none',
                      active ? 'bg-accent text-accent-foreground' : 'text-foreground',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{row.label}</span>
                    {row.badge && (
                      <span className="shrink-0 rounded-sm bg-muted px-1 py-0.5 text-caption leading-4 text-muted-foreground">
                        {row.badge}
                      </span>
                    )}
                    {row.selected && <Check className="size-3.5 shrink-0" />}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        {footer ? (
          <div className="border-t border-border/70 p-2.5">
            {footer}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
