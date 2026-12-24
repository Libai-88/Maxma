/**
 * DesignCanvasPane — 真正的设计画布入口。
 *
 * 结构：顶部项目/画板预设，左侧工具轨，中间 Konva 画板，右侧图层/属性浮层，
 * 底部缩放；旧资料卡片收进可折叠抽屉。所有改动都回写 useDesignCanvas，
 * 导出 PNG 或把图发回对话输入框。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Maximize2,
  ZoomIn,
  ZoomOut,
  Loader2,
} from 'lucide-react'

import type { WorkbenchPaneProps } from '../paneProps'
import type { MaterialDraft } from '@/api/materials'
import { useSaveSessionMaterial } from '@/hooks/useSaveSessionMaterial'
import type { CanvasTool, CanvasView, DesignAsset, DesignElement, DesignImageElement } from '@/types/designCanvas'
import type { AlignTarget } from './canvasSelection'
import { CanvasStage, type CanvasStageHandle } from './CanvasStage'
import { TOOLS, RailButton } from './DesignCanvasRail'
import { CanvasSidePanel } from './CanvasSidePanel'
import { CanvasCardsDrawer } from './CanvasCardsDrawer'
import {
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
  computeFitView,
  findArtboardPreset,
} from './canvasModel'
import { useDesignCanvas } from './useDesignCanvas'
import { normalizeSessionKey, registerDesignCanvasAgent } from './designCanvasAgentBridge'
import { getCanvasSyncStatus, loadDesignAsset, subscribeCanvasSyncStatus } from './designCanvasStorage'
import { useRuntimeRunsStore } from '@/stores/runtimeRuns'
import type { SyncStatus } from '@/types/runtime'
import { createDesignAsset, createDesignAssetFromDataUrl, useDesignImages } from './useDesignImages'
import { CANVAS_TEMPLATES, importDesignSvg } from './canvasSvg'
import { DesignCanvasHeader, CanvasRightRail } from './DesignCanvasHeader'
import { exportCanvasPng, exportCanvasSvg, saveCanvasToLibrary, sendCanvasToChat, type CanvasExportDeps } from './designCanvasExport'
import { runbookSummary } from '@/lib/runbook'
import { useTaskRunbooksStore } from '@/stores/taskRunbooks'
import { useCanvasShortcuts } from './useCanvasShortcuts'
import { useAssetDelivery } from '../useAssetDelivery'
import { emitContextItem } from '@/context/contextBus'
import { normalizeContextItem } from '@/context/contextItems'
import { annotationToContextItem, type AnnotationTarget } from '@/context/annotations'
import { useAnnotationStore } from '@/stores/annotations'
import { AnnotationComposer } from '../AnnotationComposer'
import { AnnotationTray } from '../AnnotationTray'

type SidePanel = 'layers' | 'inspector' | null
const CANVAS_ANNOTATION_FILTER = { surface: 'canvas' as const }

function selectedElementContext(element: DesignElement): string {
  const lines = [
    `元素：${element.name}（${element.type}）`,
    `位置：x=${Math.round(element.x)} y=${Math.round(element.y)} 尺寸=${Math.round(element.width)}×${Math.round(element.height)}`,
  ]
  if (element.type === 'text') {
    lines.push(`文本：${element.text}`)
    lines.push(`字号：${element.fontSize} 字重：${element.fontWeight} 对齐：${element.align}`)
  } else if (element.type === 'image') {
    lines.push(`图片：${element.alt || element.assetId} 适配：${element.fit}`)
  } else {
    lines.push(`填充：${element.fill} 描边：${element.stroke} 圆角：${element.radius}`)
  }
  return lines.join('\n')
}

export function DesignCanvasPane({
  isOpen,
  activeTab,
  sessionId,
  cards,
  onArtifactAction,
  onRemoveCard,
}: WorkbenchPaneProps) {
  // 画布一路用同一个会话键：注册给 Agent 的、存草稿的、构图缓存的必须是同一个。
  // 空会话（store 的空闲值 `''`）统一落成 'global'——两套写法混用会让 Agent
  // 找不到控制器，也会让草稿和 Agent 操作各写各的。
  const canvasSessionKey = normalizeSessionKey(sessionId)
  const sessionMaterial = useSaveSessionMaterial(sessionId)
  const canvas = useDesignCanvas(canvasSessionKey)
  const project = canvas.project
  const images = useDesignImages(project)
  const stageRef = useRef<CanvasStageHandle>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const stageHostRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const replaceTargetRef = useRef<string | null>(null)
  const fittedRef = useRef('')
  const canvasRef = useRef(canvas)
  canvasRef.current = canvas

  const [tool, setTool] = useState<CanvasTool>('select')
  const [view, setView] = useState<CanvasView>({ x: 0, y: 0, scale: 1 })
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [panel, setPanel] = useState<SidePanel>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [presetOpen, setPresetOpen] = useState(false)
  const [templateOpen, setTemplateOpen] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [annotationTarget, setAnnotationTarget] = useState<AnnotationTarget | null>(null)

  const selectedIds = canvas.selectedIds
  const selectedElements = useMemo(
    () => (project ? project.elements.filter((element) => selectedIds.includes(element.id)) : []),
    [project, selectedIds],
  )
  const selectedElement = project && canvas.selectedId
    ? project.elements.find((element) => element.id === canvas.selectedId) ?? null
    : null
  const selectionCount = selectedElements.length
  const preset = project ? findArtboardPreset(project.artboard.width, project.artboard.height) : null
  const runbook = project ? runbookSummary(project.runbook, project.updatedAt) : null
  const canvasReady = project !== null && canvas.projectKey === canvasSessionKey
  const [canvasSyncStatus, setCanvasSyncStatus] = useState<SyncStatus>(() => getCanvasSyncStatus(canvasSessionKey))
  useEffect(() => {
    const sync = () => {
      const next = getCanvasSyncStatus(canvasSessionKey)
      setCanvasSyncStatus(next)
      if (sessionId) useRuntimeRunsStore.getState().setSyncStatus('canvas', sessionId, next)
    }
    sync()
    return subscribeCanvasSyncStatus(sync)
  }, [canvasSessionKey, sessionId])

  useEffect(() => {
    if (!project?.runbook) return
    const summary = runbook
    if (!summary) return
    useTaskRunbooksStore.getState().register({
      surface: 'canvas',
      sessionKey: canvasSessionKey,
      title: project.name,
      summary,
      updatedAt: project.updatedAt,
    })
  }, [project, runbook, canvasSessionKey])

  useEffect(() => () => useTaskRunbooksStore.getState().clear('canvas', canvasSessionKey), [canvasSessionKey])

  useAssetDelivery('canvas', canvasSessionKey, canvasReady, async (content, isCurrent) => {
    try {
      let added: DesignElement | null
      if (content.kind === 'image') {
        const asset = await createDesignAssetFromDataUrl(content.dataUrl, content.name, content.mime)
        if (!isCurrent()) return false
        if (!asset) {
          setNotice('图片无法解码')
          return false
        }
        added = canvasRef.current.addImage(asset, content.materialId)
      } else {
        added = canvasRef.current.addCardText(content.text, content.name)
      }
      if (!added) {
        setNotice('放入画布失败：画布尚未就绪')
        return false
      }
      setTool('select')
      setNotice(`已将「${content.name}」放入画布`)
      return true
    } catch (error) {
      if (isCurrent()) setNotice(error instanceof Error ? error.message : '放入画布失败')
      return false
    }
  })

  useEffect(() => {
    if (!canvasReady) return
    // 必须和 ensureCanvasReady 用同一个归一化：空会话是 ''，查找用的是 'global'，
    // 直接写 `sessionId ?? 'global'` 会把控制器注册到 '' 下，Agent 永远等不到面板。
    return registerDesignCanvasAgent(canvasSessionKey, {
      getProject: () => canvasRef.current.project,
      getSelectedId: () => canvasRef.current.selectedId,
      getSelectedIds: () => canvasRef.current.selectedIds,
      commitProject: (recipe, options) => canvasRef.current.commitProject(recipe, options),
      select: (id) => canvasRef.current.select(id),
      selectMany: (ids) => canvasRef.current.selectMany(ids),
      exportPng: () => stageRef.current?.exportPng() ?? Promise.reject(new Error('画布尚未就绪')),
    })
  }, [canvasReady, canvasSessionKey])

  useEffect(() => {
    setNameDraft(project?.name ?? '')
  }, [project?.name])

  useEffect(() => {
    const node = stageHostRef.current
    if (!node) return
    const measure = () => {
      const rect = node.getBoundingClientRect()
      const width = Math.max(0, Math.floor(rect.width))
      const height = Math.max(0, Math.floor(rect.height))
      setSize((current) => (current.width === width && current.height === height ? current : { width, height }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [canvasReady])

  useEffect(() => {
    if (!project || size.width < 16 || size.height < 16) return
    const key = `${canvasSessionKey}:${project.artboard.width}x${project.artboard.height}`
    if (fittedRef.current === key) return
    fittedRef.current = key
    setView(computeFitView(project.artboard, size.width, size.height, 28))
  }, [project, canvasSessionKey, size.width, size.height])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 2400)
    return () => window.clearTimeout(timer)
  }, [notice])

  const fitToScreen = useCallback(() => {
    if (!project || size.width < 16 || size.height < 16) return
    setView(computeFitView(project.artboard, size.width, size.height, 28))
  }, [project, size.width, size.height])

  const zoomTo = useCallback((nextScale: number) => {
    setView((current) => {
      const scale = Math.min(CANVAS_MAX_ZOOM, Math.max(CANVAS_MIN_ZOOM, nextScale))
      if (scale === current.scale) return current
      const centerX = size.width / 2
      const centerY = size.height / 2
      return {
        scale,
        x: centerX - (centerX - current.x) * (scale / current.scale),
        y: centerY - (centerY - current.y) * (scale / current.scale),
      }
    })
  }, [size.width, size.height])

  const switchPanel = (next: SidePanel) => {
    setPanel((current) => (current === next ? null : next))
    setDrawerOpen(false)
  }

  const openImagePicker = (replaceId?: string) => {
    replaceTargetRef.current = replaceId ?? null
    fileInputRef.current?.click()
  }

  const handleFiles = useCallback(async (files: FileList | File[]) => {
    const all = Array.from(files)
    const list = all.filter((file) => file.type.startsWith('image/'))
    if (list.length === 0) return
    const replaceId = replaceTargetRef.current
    replaceTargetRef.current = null
    setBusy(true)
    try {
      const svgFiles = list.filter((file) => file.name.toLowerCase().endsWith('.svg') || file.type === 'image/svg+xml')
      if (svgFiles.length > 0) {
        if (replaceId) {
          setNotice('替换图片只接受位图；SVG 请用“导入 SVG”追加到画板')
          return
        }
        let imported = 0
        let skipped = 0
        for (const file of svgFiles) {
          const parsed = importDesignSvg(await file.text())
          if (parsed.elements.length === 0) {
            skipped += parsed.warnings.length || 1
            continue
          }
          const artboard = canvasRef.current.project?.artboard
          const scale = Math.min(
            (artboard?.width ?? parsed.width) / parsed.width,
            (artboard?.height ?? parsed.height) / parsed.height,
            1,
          )
          const mapped = parsed.elements.map((element) => {
            const next = {
              ...element,
              x: Math.round(element.x * scale),
              y: Math.round(element.y * scale),
              width: Math.max(1, Math.round(element.width * scale)),
              height: Math.max(1, Math.round(element.height * scale)),
            }
            if (next.type === 'text') next.fontSize = Math.max(6, Math.round(next.fontSize * scale))
            return next
          })
          canvasRef.current.commitProject((current) => ({
            ...current,
            elements: [...current.elements, ...mapped].slice(0, 200),
            updatedAt: Date.now(),
          }))
          imported += mapped.length
          skipped += parsed.warnings.length
        }
        setNotice(`已导入 SVG：${imported} 个元素${skipped > 0 ? `，跳过 ${skipped} 个不支持项` : ''}`)
        setTool('select')
        return
      }
      if (replaceId) {
        const asset = await createDesignAsset(list[0])
        if (!asset) {
          setNotice('图片读取失败，请换一张')
          return
        }
        canvasRef.current.replaceElementImage(replaceId, asset)
        setNotice('已替换图片')
        return
      }
      const assets: DesignAsset[] = []
      for (const file of list) {
        const asset = await createDesignAsset(file)
        if (asset) assets.push(asset)
      }
      for (const asset of assets) canvasRef.current.addImage(asset)
      if (assets.length > 0) {
        setNotice(`已放入 ${assets.length} 张图片`)
        setTool('select')
      } else {
        setNotice('图片读取失败，请换一张')
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '图片读取失败，请换一张')
    } finally {
      setBusy(false)
    }
  }, [])

  const handleTool = (next: CanvasTool) => {
    if (next === 'image') {
      openImagePicker()
      return
    }
    setTool(next)
  }

  /** 多选时同一补丁写到每个选中元素，只压一条撤销记录。 */
  const updateSelected = (patch: Partial<DesignElement>) => {
    if (selectedElements.length === 0) return
    if (selectedElements.length === 1) {
      canvas.updateElement(selectedElements[0]!.id, patch)
      return
    }
    canvas.updateMany(selectedElements.map((element) => ({ id: element.id, patch })))
  }

  const alignSelected = (alignment: AlignTarget) => {
    canvas.alignSelection(alignment)
  }

  const alignSelectedToEachOther = (alignment: AlignTarget) => {
    canvas.alignSelectionToEachOther(alignment)
  }

  const applyTemplate = (template: (typeof CANVAS_TEMPLATES)[number]) => {
    const next = {
      ...template.project,
      name: template.project.name,
      elements: template.project.elements.map((element) => ({ ...element })),
      updatedAt: Date.now(),
    }
    canvas.commitProject(() => next)
    setTemplateOpen(false)
    setNotice(`已应用模板：${template.name}`)
  }

  /** C5：把当前选中元素作为上下文引用送进对话（不导出整张图）。 */
  const referenceSelected = () => {
    if (!selectedElement) {
      setNotice('先在画布上选中一个元素')
      return
    }
    const item = normalizeContextItem({
      kind: 'canvas-element',
      label: `画布 · ${selectedElement.name}`,
      text: selectedElementContext(selectedElement),
      meta: {
        画板: `${project?.artboard.width ?? 0}×${project?.artboard.height ?? 0}`,
        元素: selectedElement.id,
        项目: project?.name ?? '设计画布',
      },
    }, sessionId ?? '')
    if (item) {
      emitContextItem(item)
      setNotice(`已引用画布元素「${selectedElement.name}」`)
    }
  }

  const beginCanvasAnnotation = () => {
    if (!selectedElement) {
      setNotice('先在画布上选中一个元素')
      return
    }
    setAnnotationTarget({
      surface: 'canvas',
      label: `画布 · ${selectedElement.name}`,
      quote: selectedElementContext(selectedElement),
      meta: {
        画板: `${project?.artboard.width ?? 0}×${project?.artboard.height ?? 0}`,
        元素: selectedElement.id,
        项目: project?.name ?? '设计画布',
      },
    })
  }

  const submitCanvasAnnotation = (comment: string) => {
    if (!annotationTarget) return
    const annotation = useAnnotationStore.getState().addAnnotation(sessionId, annotationTarget, comment)
    setAnnotationTarget(null)
    if (!annotation) return
    const item = annotationToContextItem(annotation)
    if (item) emitContextItem(item)
    setNotice(`已添加画布批注：${annotation.target.label}`)
  }

  const placeCard = (card: { title: string; content: string }) => {
    canvas.addCardText(card.content, card.title)
    setDrawerOpen(false)
    setPanel('inspector')
  }

  /**
   * 三种「出去」的动作走同一个 deps：busy/notice 只有一份，
   * getProject 读的是当前快照而不是渲染时捕获的旧值。
   */
  const exportDeps: CanvasExportDeps = {
    getProject: () => canvasRef.current.project,
    buildPngDataUrl: async () => {
      if (!stageRef.current) throw new Error('画布尚未就绪')
      return stageRef.current.exportPng()
    },
    sessionId,
    setBusy,
    setNotice,
  }
  const runPngExport = () => exportCanvasPng(exportDeps)
  const runSvgExport = () => exportCanvasSvg(exportDeps)
  const runSendToChat = () => sendCanvasToChat(exportDeps)
  const saveSelectionToSession = async () => {
    if (busy || sessionMaterial.saving) return
    setBusy(true)
    try {
      const captured = await sessionMaterial.save(async (): Promise<MaterialDraft | null> => {
        const current = canvasRef.current
        if (current.projectKey !== canvasSessionKey) throw new Error('当前会话的画布尚未就绪')
        const currentProject = current.project
        const selected = currentProject?.elements.filter((element) => current.selectedIds.includes(element.id)) ?? []
        if (!currentProject || selected.length === 0) throw new Error('先在画布上选中要保存的内容')
        if (selected.some((item) => item.hidden)) throw new Error('选区包含隐藏元素，无法保存')
        const element = selected.length === 1 ? selected[0] : null
        const title = element ? `${currentProject.name} · ${element.name}` : `${currentProject.name} · 选区`
        const source = `画布 · ${currentProject.name} · ${element?.name ?? '选区'}`
        if (element?.type === 'text') {
          if (!element.text.trim()) throw new Error(`元素「${element.name}」没有可保存的文字`)
          return { kind: 'text', title, source, content: element.text }
        }
        if (element?.type === 'image') {
          const asset = await loadDesignAsset(element.assetId)
          if (!asset) throw new Error(`图片「${element.name}」的原始素材不可用`)
          return { kind: 'image', title, source, content: asset.dataUrl }
        }
        const stage = stageRef.current
        if (!stage) throw new Error('画布尚未就绪')
        const content = await stage.exportSelectionPng(selected.map((item) => item.id))
        if (!content) throw new Error('选区无法生成图片')
        return { kind: 'image', title, source, content }
      })
      if (captured) setNotice(`已存到本会话资料「${captured.title}」`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '存到本会话资料失败')
    } finally {
      setBusy(false)
    }
  }

  useCanvasShortcuts({
    enabled: isOpen && activeTab === 'canvas',
    project,
    selectedElements,
    undo: canvas.undo,
    redo: canvas.redo,
    groupSelection: canvas.groupSelection,
    ungroupSelection: canvas.ungroupSelection,
    duplicateSelection: canvas.duplicateSelection,
    removeSelected: canvas.removeSelected,
    selectMany: canvas.selectMany,
    selectNone: () => canvas.select(null),
    presetOpen,
    setPresetOpen,
    templateOpen,
    setTemplateOpen,
    drawerOpen,
    setDrawerOpen,
    panelOpen: Boolean(panel),
    closePanel: () => setPanel(null),
    setTool,
    onImageToolShortcut: () => openImagePicker(),
    tools: TOOLS,
  })


  const toolMeta = useMemo(() => TOOLS.find((item) => item.id === tool) ?? TOOLS[0], [tool])

  if (!project) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center gap-2 text-caption text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        正在打开设计画布…
      </div>
    )
  }

  return (
    <div
      className="relative flex h-full min-h-0 flex-col overflow-hidden"
      data-design-canvas="true"
      data-project-name={project.name}
      data-element-count={project.elements.length}
      data-selected-id={canvas.selectedId ?? ''}
      data-selected-ids={selectedIds.join(',')}
      data-selection-count={selectionCount}
      data-selected-x={selectedElement ? Math.round(selectedElement.x) : ''}
      data-selected-y={selectedElement ? Math.round(selectedElement.y) : ''}
      data-tool={tool}
      data-artboard-width={project.artboard.width}
      data-artboard-height={project.artboard.height}
      data-view-x={view.x}
      data-view-y={view.y}
      data-view-scale={view.scale}
      data-canvas-sync={canvasSyncStatus}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.svg"
        multiple
        className="hidden"
        aria-label="导入画布图片或 SVG"
        onChange={(event) => {
          const files = event.target.files
          if (files) void handleFiles(files)
          event.target.value = ''
        }}
      />

      <DesignCanvasHeader
        project={project}
        summary={runbook}
        syncStatus={canvasSyncStatus}
        preset={preset}
        nameDraft={nameDraft}
        onNameDraft={setNameDraft}
        onCommitName={canvas.setProjectName}
        busy={busy}
        presetOpen={presetOpen}
        setPresetOpen={setPresetOpen}
        templateOpen={templateOpen}
        setTemplateOpen={setTemplateOpen}
        canUndo={canvas.canUndo}
        canRedo={canvas.canRedo}
        canReference={Boolean(selectedElement)}
        canSaveMaterial={Boolean(sessionId) && canvasReady && selectionCount > 0 && !sessionMaterial.saving}
        onSaveMaterial={() => void saveSelectionToSession()}
        onApplyPreset={canvas.applyPreset}
        onApplyTemplate={applyTemplate}
        onImport={() => openImagePicker()}
        onExportSvg={() => void runSvgExport()}
        onExportPng={() => void runPngExport()}
        onSendToChat={() => void runSendToChat()}
        onReference={beginCanvasAnnotation}
        onUndo={canvas.undo}
        onRedo={canvas.redo}
      />

      {annotationTarget && (
        <div className="shrink-0 px-2 pt-2">
          <AnnotationComposer
            title={annotationTarget.label}
            quote={annotationTarget.quote}
            placeholder="说明这个画布元素要问 AI 或要修改什么…"
            onCancel={() => setAnnotationTarget(null)}
            onSubmit={submitCanvasAnnotation}
            onReference={() => {
              referenceSelected()
              setAnnotationTarget(null)
            }}
          />
        </div>
      )}
      <AnnotationTray sessionId={sessionId} filter={CANVAS_ANNOTATION_FILTER} title="画布批注" className="mx-2 mt-2" onNotice={setNotice} />

      <div ref={hostRef} className="relative min-h-0 flex-1 overflow-hidden bg-muted/30">
        <div ref={stageHostRef} className="absolute inset-y-0 left-11 right-11">
          <CanvasStage
            ref={stageRef}
            project={project}
            images={images}
            width={size.width}
            height={size.height}
            view={view}
            tool={tool}
            selectedIds={selectedIds}
            onViewChange={setView}
            onSelectionChange={canvas.selectMany}
            onToggleSelection={canvas.toggleSelected}
            onBeginHistory={canvas.beginHistory}
            onUpdateElement={canvas.updateElement}
            onUpdateMany={canvas.updateMany}
            onAddText={canvas.addTextAt}
            onAddShape={canvas.addShape}
            onFiles={handleFiles}
          />
        </div>

        <div className="elev-2 absolute left-2 top-2 z-10 flex flex-col gap-1 rounded-lg ring-1 ring-border/70 bg-background/90 p-1">
          {TOOLS.map((item) => {
            const Icon = item.icon
            return (
              <RailButton
                key={item.id}
                label={`${item.label}（${item.key}）`}
                active={tool === item.id}
                onClick={() => handleTool(item.id)}
              >
                <Icon className="size-3.5" />
              </RailButton>
            )
          })}
        </div>

        <CanvasRightRail
          panel={panel}
          drawerOpen={drawerOpen}
          cardCount={cards.length}
          busy={busy || sessionMaterial.saving}
          onToggleLayers={() => switchPanel('layers')}
          onToggleInspector={() => switchPanel('inspector')}
          onToggleDrawer={() => {
            setDrawerOpen((open) => !open)
            setPanel(null)
          }}
          onSaveToLibrary={() => { void saveCanvasToLibrary(exportDeps) }}
        />

        <div className="elev-1 absolute bottom-2 right-2 z-10 flex items-center gap-0.5 rounded-md ring-1 ring-border/70 bg-background/90 px-1 py-0.5">
          <button
            type="button"
            aria-label="缩小"
            onClick={() => zoomTo(view.scale * 0.85)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground duration-fast hover:bg-muted/50 hover:text-foreground"
          >
            <ZoomOut className="size-3.5" />
          </button>
          <button
            type="button"
            title="适应画布"
            onClick={fitToScreen}
            className="h-6 min-w-11 rounded-sm px-1 text-caption tabular-nums text-muted-foreground duration-fast hover:bg-muted/50 hover:text-foreground"
          >
            {Math.round(view.scale * 100)}%
          </button>
          <button
            type="button"
            aria-label="放大"
            onClick={() => zoomTo(view.scale * 1.18)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground duration-fast hover:bg-muted/50 hover:text-foreground"
          >
            <ZoomIn className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="适应画布"
            onClick={fitToScreen}
            className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground duration-fast hover:bg-muted/50 hover:text-foreground"
          >
            <Maximize2 className="size-3.5" />
          </button>
        </div>

        <div className="pointer-events-none absolute bottom-2 left-14 z-10 max-w-[60%] rounded-sm bg-background/80 px-1.5 py-1 text-caption text-muted-foreground">
          {toolMeta.hint}
          <span className="mx-1 text-border">·</span>
          {project.artboard.width}×{project.artboard.height}
        </div>

        {busy && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-background/40">
            <span className="elev-2 inline-flex items-center gap-2 border border-[var(--nd-rule)] bg-[var(--nd-paper)] px-3 py-1.5 text-caption text-foreground">
              <Loader2 className="size-3.5 animate-spin" /> 处理中…
            </span>
          </div>
        )}

        {notice && (
          <div role="status" className="elev-2 absolute left-1/2 top-12 z-30 -translate-x-1/2 border border-[var(--nd-rule)] bg-[var(--nd-paper)] px-3 py-1.5 font-mono text-micro text-foreground">
            {notice}
          </div>
        )}

        {panel && (
          <CanvasSidePanel
            panel={panel}
            onClose={() => setPanel(null)}
            project={project}
            selectedIds={selectedIds}
            selectionCount={selectionCount}
            selectedElement={selectedElement}
            canvas={canvas}
            onPatch={updateSelected}
            onAlign={alignSelected}
            onAlignEach={alignSelectedToEachOther}
            onDistribute={(axis) => canvas.distributeSelection(axis)}
            onReplaceImage={selectedElement?.type === 'image'
              ? () => openImagePicker((selectedElement as DesignImageElement).id)
              : () => undefined}
          />
        )}

        <CanvasCardsDrawer
          open={drawerOpen}
          cards={cards}
          onClose={() => setDrawerOpen(false)}
          onArtifactAction={onArtifactAction}
          onRemoveCard={onRemoveCard}
          onPlaceCard={placeCard}
        />
      </div>
    </div>
  )
}
