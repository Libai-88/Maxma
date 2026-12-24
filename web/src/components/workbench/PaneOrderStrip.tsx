import { useMemo, useState } from 'react'
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent } from 'react'
import { ChevronDown, Plus, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { WorkbenchTab } from '@/types/workbench'
import { useWorkbenchStore } from '@/stores/workbench'
import { WORKBENCH_PANE_LABELS, WORKBENCH_PANES } from './panes'

const PANE_META = new Map(WORKBENCH_PANES.map((pane) => [pane.id, pane] as const))

export function PaneOrderStrip({
  tabs,
  activeTab,
  pickerOpen,
  onOpenPicker,
  onAdd,
  onSelect,
  onClose,
}: {
  tabs: WorkbenchTab[]
  activeTab: WorkbenchTab
  pickerOpen: boolean
  onOpenPicker: (trigger: HTMLButtonElement) => void
  onAdd: (trigger: HTMLButtonElement) => void
  onSelect: (tab: WorkbenchTab) => void
  onClose: (tab: WorkbenchTab) => void
}) {
  const paneOrder = useWorkbenchStore((state) => state.paneOrder)
  const reorderPane = useWorkbenchStore((state) => state.reorderPane)
  const [dragging, setDragging] = useState<WorkbenchTab | null>(null)
  const [over, setOver] = useState<WorkbenchTab | null>(null)
  const ordered = useMemo(
    () => [...tabs].sort((a, b) => paneOrder.indexOf(a) - paneOrder.indexOf(b)),
    [tabs, paneOrder],
  )
  const activeMeta = PANE_META.get(activeTab)
  const ActiveIcon = activeMeta?.icon
  const activeLabel = WORKBENCH_PANE_LABELS[activeTab]

  function onDragStart(event: ReactDragEvent<HTMLElement>, tab: WorkbenchTab) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', tab)
    setDragging(tab)
    setOver(null)
  }

  function onDragOver(event: ReactDragEvent<HTMLElement>, tab: WorkbenchTab) {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (dragging && dragging !== tab) setOver(tab)
  }

  function onDrop(event: ReactDragEvent<HTMLElement>, tab: WorkbenchTab) {
    event.preventDefault()
    const raw = event.dataTransfer.getData('text/plain')
    const source = (raw || dragging || '') as WorkbenchTab
    if (source && source !== tab) reorderPane(source, tab)
    setDragging(null)
    setOver(null)
  }

  function endDrag() {
    setDragging(null)
    setOver(null)
  }

  return (
    <div className="flex min-w-0 items-center gap-1">
      <div role="tablist" aria-label="当前工作台面板" className="flex min-w-0 items-center gap-1 overflow-x-auto scrollbar-thin">
        {ordered.map((tab) => {
          const meta = PANE_META.get(tab)
          const Icon = meta?.icon
          const label = WORKBENCH_PANE_LABELS[tab]
          if (!meta || !Icon) return null
          const active = tab === activeTab
          const dragClass = cn(
            dragging === tab && 'opacity-45',
            over === tab && dragging !== tab && 'ring-2 ring-link/50',
          )
          const closeButton = (
            <button
              type="button"
              aria-label={`关闭面板：${label}`}
              title={`关闭${label}`}
              onClick={(event) => {
                event.stopPropagation()
                onClose(tab)
              }}
              className="absolute -right-1.5 -top-1.5 z-10 flex size-4 items-center justify-center rounded-full border border-border bg-background text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring group-hover:opacity-100 group-focus-within:opacity-100"
            >
              <X className="size-2.5" aria-hidden="true" />
            </button>
          )
          const middleClickClose = (event: ReactMouseEvent<HTMLButtonElement>) => {
            if (event.button === 1) {
              event.preventDefault()
              onClose(tab)
            }
          }
          if (active) {
            return (
              <div key={tab} className="group relative shrink-0">
                <button
                  type="button"
                  role="tab"
                  aria-selected="true"
                  aria-haspopup="dialog"
                  aria-expanded={pickerOpen}
                  aria-controls="workbench-pane-picker"
                  aria-label={`${activeLabel}，展开面板列表`}
                  data-workbench-pane-switcher="true"
                  data-pane-chip={tab}
                  draggable
                  onDragStart={(event) => onDragStart(event, tab)}
                  onDragOver={(event) => onDragOver(event, tab)}
                  onDrop={(event) => onDrop(event, tab)}
                  onDragEnd={endDrag}
                  className={cn(
                    'inline-flex h-7 min-w-0 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-secondary px-2 text-ui font-medium text-secondary-foreground transition-colors duration-fast hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    dragClass,
                  )}
                  title={`${label} · 拖动可调整顺序，点击展开面板列表；中键关闭`}
                  onPointerEnter={() => void meta.load()}
                  onFocus={() => void meta.load()}
                  onAuxClick={middleClickClose}
                  onClick={(event) => onOpenPicker(event.currentTarget)}
                >
                  {ActiveIcon && <ActiveIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                  <span className="truncate">{activeLabel}</span>
                  <ChevronDown
                    className={cn('size-3 shrink-0 text-muted-foreground transition-transform duration-base ease-out-quint', pickerOpen && 'rotate-180')}
                    aria-hidden="true"
                  />
                </button>
                {closeButton}
              </div>
            )
          }
          return (
            <div key={tab} className="group relative shrink-0">
              <button
                type="button"
                role="tab"
                aria-selected="false"
                aria-label={`切换到${label}`}
                data-pane-chip={tab}
                draggable
                onDragStart={(event) => onDragStart(event, tab)}
                onDragOver={(event) => onDragOver(event, tab)}
                onDrop={(event) => onDrop(event, tab)}
                onDragEnd={endDrag}
                title={`${label} · 拖动调整顺序；中键或右上角 × 关闭`}
                onPointerEnter={() => void meta.load()}
                onFocus={() => void meta.load()}
                onAuxClick={middleClickClose}
                onClick={() => onSelect(tab)}
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  dragClass,
                )}
              >
                <Icon className="size-3.5" aria-hidden="true" />
                <span className="sr-only">{label}</span>
              </button>
              {closeButton}
            </div>
          )
        })}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0"
        aria-label="添加工作台面板"
        title="打开更多面板"
        onClick={(event) => onAdd(event.currentTarget)}
      >
        <Plus className="size-3.5" />
      </Button>
    </div>
  )
}
