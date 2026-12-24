/**
 * DesignCanvasHeader — 画布顶部：项目名、画板预设、模板、导出与发到对话。
 *
 * 从 DesignCanvasPane 抽出。两个下拉菜单渲染在 header 内部（`absolute top-full`），
 * 所以它们的开合状态与菜单 DOM 必须留在同一个组件里，否则层级与定位会散掉。
 *
 * ⚠️ RailButton 的 `label` 就是 `aria-label`：真机脚本与无障碍都按它找按钮，
 * 文案不要改。
 */
import {
  Check,
  ChevronDown,
  Download,
  FileCode2,
  Frame,
  Layers,
  LibraryBig,
  FolderOpen,
  LayoutTemplate,
  Loader2,
  MessageSquarePlus,
  Redo2,
  Send,
  SlidersHorizontal,
  Undo2,
  Upload,
} from 'lucide-react'

import type { ArtboardPreset, DesignProject } from '@/types/designCanvas'
import type { RunbookSummary } from '@/lib/runbook'
import type { SyncStatus } from '@/types/runtime'
import { ARTBOARD_PRESETS } from './canvasModel'
import { CANVAS_TEMPLATES } from './canvasSvg'
import { RailButton } from './DesignCanvasRail'

export interface DesignCanvasHeaderProps {
  project: DesignProject
  summary?: RunbookSummary | null
  syncStatus?: SyncStatus
  /** 当前画板尺寸匹配到的预设；不匹配时展示实际尺寸。 */
  preset: ArtboardPreset | null
  nameDraft: string
  onNameDraft: (value: string) => void
  onCommitName: (value: string) => void
  busy: boolean
  presetOpen: boolean
  setPresetOpen: (open: boolean) => void
  templateOpen: boolean
  setTemplateOpen: (open: boolean) => void
  canUndo: boolean
  canRedo: boolean
  canReference: boolean
  canSaveMaterial: boolean
  onSaveMaterial: () => void
  onApplyPreset: (preset: ArtboardPreset) => void
  onApplyTemplate: (template: (typeof CANVAS_TEMPLATES)[number]) => void
  onImport: () => void
  onExportSvg: () => void
  onExportPng: () => void
  onSendToChat: () => void
  onReference: () => void
  onUndo: () => void
  onRedo: () => void
}

export function DesignCanvasHeader({
  project,
  summary,
  syncStatus = 'idle',
  preset,
  nameDraft,
  onNameDraft,
  onCommitName,
  busy,
  presetOpen,
  setPresetOpen,
  templateOpen,
  setTemplateOpen,
  canUndo,
  canRedo,
  canReference,
  canSaveMaterial,
  onSaveMaterial,
  onApplyPreset,
  onApplyTemplate,
  onImport,
  onExportSvg,
  onExportPng,
  onSendToChat,
  onReference,
  onUndo,
  onRedo,
}: DesignCanvasHeaderProps) {
  return (
    <header className="relative z-10 flex shrink-0 items-center gap-1 border-b border-border/70 bg-background/80 px-2 py-1.5">
      <Frame className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <input
        value={nameDraft}
        onChange={(event) => {
          onNameDraft(event.target.value)
          onCommitName(event.target.value)
        }}
        onBlur={(event) => {
          const raw = event.currentTarget.value.trim().slice(0, 80) || '未命名设计'
          onCommitName(raw)
          onNameDraft(raw)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          }
          if (event.key === 'Escape') {
            onNameDraft(project.name)
            event.currentTarget.blur()
          }
        }}
        aria-label="设计项目名称"
        className="h-7 min-w-0 flex-1 rounded-md ring-1 ring-transparent bg-transparent px-1 text-ui font-medium text-foreground outline-none duration-fast focus:ring-border/70 focus:bg-background/70"
      />
      {summary && summary.researchCount > 0 && (
        <span data-canvas-research-count={summary.researchCount} className="shrink-0 text-micro text-muted-foreground" title={`已记录 ${summary.researchCount} 条研究资料`}>
          研究 {summary.researchCount}
        </span>
      )}
      {syncStatus !== 'idle' && (
        <span
          data-canvas-sync-badge={syncStatus}
          className={`shrink-0 text-micro ${syncStatus === 'conflict' || syncStatus === 'error' || syncStatus === 'offline' ? 'text-destructive' : 'text-warning'}`}
        >
          {syncStatus === 'conflict' ? '同步冲突' : syncStatus === 'offline' || syncStatus === 'error' ? '同步异常' : '待同步'}
        </span>
      )}
      {summary && (summary.researchIds.length > 0 || summary.researchMaterialIds.length > 0 || summary.runIds.length > 0) && (
        <span
          className="hidden max-w-[34vw] truncate font-mono text-micro text-muted-foreground lg:inline"
          title={[...summary.researchIds, ...summary.researchMaterialIds, ...summary.runIds].join('、')}
          data-artifact-identifiers
        >
          {summary.researchIds.length > 0 && `researchId ${summary.researchIds.slice(-1)[0]} · `}
          {summary.researchMaterialIds.length > 0 && `materialIds ${summary.researchMaterialIds.slice(-2).join('、')} · `}
          {summary.runIds.length > 0 && `runId ${summary.runIds.slice(-1)[0]}`}
        </span>
      )}
      <button
        type="button"
        aria-haspopup="menu"
        aria-label="画板尺寸预设"
        aria-expanded={presetOpen}
        onClick={() => setPresetOpen(!presetOpen)}
        className="inline-flex h-7 max-w-[124px] shrink-0 items-center gap-1 rounded-md ring-1 ring-border/60 px-1.5 text-caption text-muted-foreground duration-fast hover:bg-muted/50 hover:text-foreground"
      >
        <span className="truncate">{preset?.label ?? `${project.artboard.width}×${project.artboard.height}`}</span>
        <ChevronDown className={`size-3 shrink-0 duration-fast ${presetOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      <RailButton label="导入图片或 SVG" disabled={busy} onClick={onImport}>
        <Upload className="size-3.5" />
      </RailButton>
      <RailButton label="导出 SVG" disabled={busy} onClick={onExportSvg}>
        <FileCode2 className="size-3.5" />
      </RailButton>
      <RailButton
        label="套用模板"
        disabled={busy}
        onClick={() => {
          setTemplateOpen(!templateOpen)
          setPresetOpen(false)
        }}
      >
        <LayoutTemplate className="size-3.5" />
      </RailButton>
      <RailButton label="批注或引用选中元素" disabled={!canReference} onClick={onReference}>
        <MessageSquarePlus className="size-3.5" />
      </RailButton>
      <RailButton label="将画布选中内容存入材料库" disabled={!canSaveMaterial || busy} onClick={onSaveMaterial}>
        <LibraryBig className="size-3.5" />
      </RailButton>
      <RailButton label="撤销" disabled={!canUndo} onClick={onUndo}><Undo2 className="size-3.5" /></RailButton>
      <RailButton label="重做" disabled={!canRedo} onClick={onRedo}><Redo2 className="size-3.5" /></RailButton>
      <RailButton label="导出 PNG" disabled={busy} onClick={onExportPng}>
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
      </RailButton>
      <RailButton label="发到对话" disabled={busy} onClick={onSendToChat}>
        <Send className="size-3.5" />
      </RailButton>

      {presetOpen && (
        <>
          <div className="fixed inset-0 z-40" aria-hidden="true" onClick={() => setPresetOpen(false)} />
          <div
            role="menu"
            aria-label="画板尺寸预设"
            className="elev-3 absolute left-2 right-2 top-full z-50 mt-1 overflow-hidden rounded-xl ring-1 ring-border bg-popover p-1"
          >
            {ARTBOARD_PRESETS.map((item) => {
              const active = item.width === project.artboard.width && item.height === project.artboard.height
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  onClick={() => {
                    onApplyPreset(item)
                    setPresetOpen(false)
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left duration-fast ${
                    active ? 'bg-secondary text-secondary-foreground' : 'hover:bg-accent/60'
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block text-caption font-medium">{item.label}</span>
                    <span className="mt-0.5 block text-caption text-muted-foreground">{item.hint}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 text-caption tabular-nums text-muted-foreground">
                    {item.width}×{item.height}
                    {active && <Check className="size-3.5" aria-hidden="true" />}
                  </span>
                </button>
              )
            })}
          </div>
        </>
      )}
      {templateOpen && (
        <>
          <div className="fixed inset-0 z-40" aria-hidden="true" onClick={() => setTemplateOpen(false)} />
          <div
            role="menu"
            aria-label="画布模板"
            className="elev-3 absolute left-2 top-full z-50 mt-1 w-72 overflow-hidden rounded-xl ring-1 ring-border bg-popover p-1"
          >
            <p className="px-2 pb-1 pt-1 text-caption text-muted-foreground">内置模板 · 应用后会替换当前画板内容，可用撤销恢复</p>
            {CANVAS_TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                role="menuitem"
                onClick={() => onApplyTemplate(template)}
                className="flex w-full flex-col items-start rounded-md px-2 py-2 text-left duration-fast hover:bg-accent/60"
              >
                <span className="text-caption font-medium">{template.name}</span>
                <span className="mt-0.5 text-caption text-muted-foreground">{template.description}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </header>
  )
}

/** 右侧浮轨（图层/属性/卡片抽屉）：与 header 一起属于「画布外壳」。 */
export function CanvasRightRail({
  panel,
  drawerOpen,
  cardCount,
  busy,
  onToggleLayers,
  onToggleInspector,
  onToggleDrawer,
  onSaveToLibrary,
}: {
  panel: 'layers' | 'inspector' | null
  drawerOpen: boolean
  cardCount: number
  busy: boolean
  onToggleLayers: () => void
  onToggleInspector: () => void
  onToggleDrawer: () => void
  onSaveToLibrary: () => void
}) {
  return (
    <div className="elev-2 absolute right-2 top-2 z-10 flex flex-col gap-1 rounded-lg ring-1 ring-border/70 bg-background/90 p-1">
      <RailButton label="图层" active={panel === 'layers'} onClick={onToggleLayers}>
        <Layers className="size-3.5" />
      </RailButton>
      <RailButton label="属性" active={panel === 'inspector'} onClick={onToggleInspector}>
        <SlidersHorizontalIcon />
      </RailButton>
      <RailButton label="存入素材库" disabled={busy} onClick={onSaveToLibrary}>
        <LibraryBig className="size-3.5" />
      </RailButton>
      <button
        type="button"
        aria-label={`资料卡片${cardCount ? `（${cardCount}）` : ''}`}
        title="资料卡片"
        onClick={onToggleDrawer}
        className={`elev-1 relative inline-flex h-7 w-7 items-center justify-center rounded-md border text-muted-foreground duration-fast ${
          drawerOpen ? 'border-link/50 bg-primary/10 text-link' : 'border-border/60 bg-background/90 hover:bg-muted/50 hover:text-foreground'
        }`}
      >
        <FolderOpenIcon />
        {cardCount > 0 && (
          <span className="absolute -right-1 -top-1 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-0.5 text-caption text-primary-foreground">
            {cardCount > 9 ? '9+' : cardCount}
          </span>
        )}
      </button>
    </div>
  )
}

/** 图标单独命名，避免和 header 里没有的图标混淆。 */
function SlidersHorizontalIcon() {
  return <SlidersHorizontal className="size-3.5" />
}

function FolderOpenIcon() {
  return <FolderOpen className="size-3.5" />
}
