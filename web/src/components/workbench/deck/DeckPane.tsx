/**
 * 工作台「演示」面板：幻灯片列表 + 可编辑舞台 + 属性检查器。
 *
 * 用户直接编辑；Agent 经 deckAgentBridge 在同一份 DeckDoc 上增量操作；
 * 两者共享撤销栈与自动保存，导出时交给后端写原生 .pptx。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Download,
  FileInput,
  LayoutTemplate,
  Loader2,
  Play,
  Plus,
  Redo2,
  Square,
  Undo2,
} from 'lucide-react'

import type { WorkbenchPaneProps } from '../paneProps'
import type { DeckAspect, DeckDoc, DeckThemeId } from '@/types/deck'
import type { DeckTemplatePack } from '@/types/deckTemplate'
import { deckTheme } from '@/lib/deckThemes'
import { deckStageSize, slideTitle } from '@/lib/deckLayouts'
import { deckToTemplatePack, saveCustomTemplatePack } from '@/lib/deckTemplateStore'
import { useDeck } from './useDeck'
import { normalizeDeckSessionKey, registerDeckAgent } from './deckAgentBridge'
import { DeckSlideRail } from './DeckSlideRail'
import { DeckInspector } from './DeckInspector'
import { DeckStage } from './DeckStage'
import { DeckSlideView } from './DeckSlideView'
import { DeckPresenceBar } from './DeckPresenceBar'
import { DeckTemplateGallery } from './DeckTemplateGallery'
import { Button } from '@/components/ui/button'
import { api } from '@/api'
import { emitContextItem } from '@/context/contextBus'
import { normalizeContextItem } from '@/context/contextItems'
import { useAnnotationStore } from '@/stores/annotations'
import { AnnotationComposer } from '../AnnotationComposer'
import { AnnotationTray } from '../AnnotationTray'
import type { AnnotationTarget } from '@/context/annotations'
import { cn } from '@/lib/utils'

const DECK_ANNOTATION_FILTER = { surface: 'deck' as const }

export function DeckPane({ sessionId }: WorkbenchPaneProps) {
  const sessionKey = normalizeDeckSessionKey(sessionId)
  const deckState = useDeck(sessionKey)
  const deck = deckState.deck
  const [panel, setPanel] = useState<'inspector' | 'present' | 'templates' | null>(null)
  const [templateMode, setTemplateMode] = useState<'deck' | 'page'>('page')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [annotationTarget, setAnnotationTarget] = useState<AnnotationTarget | null>(null)
  const [layoutMode, setLayoutMode] = useState<'wide' | 'medium' | 'narrow'>('wide')
  const hostRef = useRef<HTMLDivElement>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const templateImportRef = useRef<HTMLInputElement>(null)
  const deckRef = useRef(deckState)
  deckRef.current = deckState

  const addAnnotation = useAnnotationStore((state) => state.addAnnotation)
  const setAnnotationStatus = useAnnotationStore((state) => state.setAnnotationStatus)

  const theme = deck ? deckTheme(deck.themeId) : deckTheme('midnight')
  const slide = deck?.slides.find((item) => item.id === deckState.selectedSlideId) ?? deck?.slides[0] ?? null
  const element = slide?.elements.find((item) => item.id === deckState.selectedElementId) ?? null
  const stage = deck ? deckStageSize(deck.aspect) : deckStageSize('16:9')

  useEffect(() => {
    if (!deck) return
    return registerDeckAgent(sessionKey, deckRef.current.agentController)
  }, [deck, sessionKey])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 2600)
    return () => window.clearTimeout(timer)
  }, [notice])

  // 面板首次挂载时先量宽度再上屏：避免 380px 工作台先按宽布局渲染一帧再跳变。
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    const measure = () => {
      const width = host.clientWidth
      setLayoutMode(width >= 780 ? 'wide' : width >= 560 ? 'medium' : 'narrow')
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [deck])

  const handleSlideUpdate = useCallback((patch: Record<string, unknown>) => {
    if (!deck || !slide) return
    if (typeof patch.__setTheme === 'string') {
      deckState.setTheme(patch.__setTheme as DeckThemeId)
      return
    }
    if (typeof patch.__setAspect === 'string') {
      deckState.setAspect(patch.__setAspect as DeckAspect)
      return
    }
    deckState.updateSlide(slide.id, patch)
  }, [deck, deckState, slide])

  const handleElementUpdate = useCallback((patch: Record<string, unknown>) => {
    if (!deck || !slide || !element) return
    deckState.updateElement(element.id, patch, slide.id)
  }, [deck, deckState, element, slide])

  async function exportDeck() {
    if (!deck || busy) return
    setBusy('export')
    setError('')
    try {
      const roots = await api.listWorkspaceRoots()
      const root = roots.roots.find((item) => item.available !== false)
      const result = await api.exportDeck({
        deck,
        ...(root ? { rootId: root.id } : {}),
      })
      setNotice(`已导出 ${result.filename}（${Math.max(1, Math.round(result.bytes / 1024))} KB）`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }

  async function importPptx(file: File) {
    if (!file || busy) return
    setBusy('import')
    setError('')
    try {
      const result = await api.importDeck(file, file.name)
      deckState.importDeckDoc(result.deck, file.name)
      setNotice(result.warnings[0] ?? `已导入 ${file.name}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }

  /** 把一份 PPTX 存成模板：导入 → 转成模板包 → 落库，不切换当前文档。 */
  async function importPptxAsTemplate(file: File) {
    if (!file || busy) return
    setBusy('template')
    setError('')
    try {
      const result = await api.importDeck(file, file.name)
      const pack = deckToTemplatePack(result.deck, { name: file.name.replace(/\.pptx$/i, ''), sourcePath: file.name })
      if (pack.pages.length === 0) {
        setError('这份 PPTX 没有可复用的版式（可能全是组合对象或 SmartArt）')
        return
      }
      const saved = await saveCustomTemplatePack(pack)
      setNotice(saved
        ? `已存为模板「${pack.name}」，共 ${pack.pages.length} 页`
        : '模板保存失败：本地存储不可用')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }

  function applyTemplatePack(pack: DeckTemplatePack) {
    deckState.newDeck({
      title: pack.name,
      themeId: pack.themeId,
      aspect: pack.aspect,
      templateId: pack.id,
    })
    setPanel(null)
    setNotice(`已用「${pack.name}」新建演示，共 ${pack.pages.length} 页`)
  }

  function applyTemplatePage(pack: DeckTemplatePack, pageIndex: number) {
    const page = pack.pages[pageIndex]
    const inserted = deckState.applyTemplatePage(pack, pageIndex, {
      ...(slide ? { title: slideTitle(slide) } : {}),
    })
    if (!inserted) {
      setError('插入模板页失败：可能已达到页数上限')
      return
    }
    setNotice(`已插入「${page?.name ?? '模板页'}」`)
  }

  function addSlide() {
    if (!deck) return
    const currentIndex = deck.slides.findIndex((item) => item.id === deckState.selectedSlideId)
    deckState.addSlide(
      { layout: 'title-bullets', title: '新的一页', bullets: ['要点一', '要点二'] },
      deck.slides[Math.max(0, currentIndex)]?.id,
    )
  }

  function addTextToSlide() {
    if (!deck || !slide) return
    const id = deckState.addElement({
      type: 'text',
      text: '双击检查器里的文字内容进行修改',
      x: Math.round(stage.width * 0.1),
      y: Math.round(stage.height * 0.45),
      width: Math.round(stage.width * 0.5),
      height: 120,
      fontSize: 28,
      color: theme.text,
    }, slide.id)
    if (!id) setError('添加文字失败：请先选择一页')
  }

  function addAnnotationFromSelection() {
    if (!deck || !slide) return
    const title = slideTitle(slide)
    setAnnotationTarget({
      surface: 'deck',
      label: `第 ${deck.slides.findIndex((item) => item.id === slide.id) + 1} 页 · ${title}`,
      ...(element && element.type === 'text' ? { quote: element.text.slice(0, 4000) } : {}),
      meta: {
        deckId: deck.id,
        slideId: slide.id,
        ...(element ? { elementId: element.id } : {}),
        页序: String(deck.slides.findIndex((item) => item.id === slide.id) + 1),
        ...(element ? { 元素: element.name || element.type } : {}),
      },
    })
  }

  function submitAnnotation(comment: string) {
    if (!annotationTarget) return
    const annotation = addAnnotation(sessionId, annotationTarget, comment)
    setAnnotationTarget(null)
    if (annotation) {
      setAnnotationStatus(sessionId, annotation.id, 'queued')
      setNotice('已加入批注，可在下方批注列表里发送给 Maxma')
    }
  }

  function pushDeckContext() {
    if (!deck || !slide) return
    const lines = [
      `演示文稿：${deck.title}`,
      `第 ${deck.slides.findIndex((item) => item.id === slide.id) + 1}/${deck.slides.length} 页 · 版式 ${slide.layout}`,
      `页面标题：${slideTitle(slide)}`,
    ]
    if (element) {
      lines.push(`选中元素：${element.name || element.type}（${element.id}）`)
      if (element.type === 'text') lines.push(`文字：${element.text.slice(0, 1200)}`)
    }
    const item = normalizeContextItem({
      kind: 'office-paragraph',
      label: `演示 · ${slideTitle(slide)}`,
      text: lines.join('\n'),
      meta: { deckId: deck.id, slideId: slide.id, ...(element ? { elementId: element.id } : {}) },
    }, sessionId ?? '')
    if (item) {
      emitContextItem(item)
      setNotice('已把当前页加入对话引用')
    }
  }

  if (deckState.loading || !deck) {
    return (
      <div ref={hostRef} className="flex flex-1 items-center justify-center gap-2 text-caption text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />正在加载演示文稿…
      </div>
    )
  }

  const slideIndex = deck.slides.findIndex((item) => item.id === slide?.id)
  const presenting = panel === 'present'

  return (
    <div ref={hostRef} className="relative flex min-h-0 flex-1 flex-col" data-deck-pane="true">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-2 pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <input
            value={deck.title}
            aria-label="演示标题"
            maxLength={160}
            onChange={(event) => deckState.setTitle(event.target.value)}
            className="min-w-0 max-w-48 truncate rounded-md border border-transparent bg-transparent px-2.5 py-1.5 text-ui font-medium text-foreground outline-none transition-colors duration-fast hover:border-border/60 focus:border-link/60"
          />
          <span className="shrink-0 text-micro tabular-nums text-muted-foreground">
            {slideIndex + 1}/{deck.slides.length} · {deck.themeId}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button variant="ghost" size="icon-xs" aria-label="撤销" title="撤销（Ctrl+Z）" disabled={!deckState.canUndo} onClick={deckState.undo}>
            <Undo2 className="size-3.5" />
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="重做" title="重做（Ctrl+Shift+Z）" disabled={!deckState.canRedo} onClick={deckState.redo}>
            <Redo2 className="size-3.5" />
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="添加文字" title="添加文字" onClick={addTextToSlide}>
            <Plus className="size-3.5" />
          </Button>
          <Button
            variant={panel === 'templates' ? 'secondary' : 'ghost'}
            size="icon-xs"
            aria-label="模板"
            title="模板"
            onClick={() => setPanel(panel === 'templates' ? null : 'templates')}
          >
            <LayoutTemplate className="size-3.5" />
          </Button>
          <Button
            variant={presenting ? 'secondary' : 'ghost'}
            size="icon-xs"
            aria-label={presenting ? '退出演示' : '演示模式'}
            title={presenting ? '退出演示' : '演示模式'}
            onClick={() => setPanel(presenting ? null : 'present')}
          >
            {presenting ? <Square className="size-3.5" /> : <Play className="size-3.5" />}
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="导入 PPTX" title="导入 PPTX" disabled={busy === 'import'} onClick={() => importRef.current?.click()}>
            {busy === 'import' ? <Loader2 className="size-3.5 animate-spin" /> : <FileInput className="size-3.5" />}
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="导出 PPTX" title="导出 PPTX" disabled={busy === 'export'} onClick={() => void exportDeck()}>
            {busy === 'export' ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
          </Button>
        </div>
      </header>

      <input
        ref={importRef}
        type="file"
        accept=".pptx"
        className="hidden"
        aria-label="选择要导入的 PPTX"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void importPptx(file)
        }}
      />

      <input
        ref={templateImportRef}
        type="file"
        accept=".pptx"
        className="hidden"
        aria-label="选择要存为模板的 PPTX"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void importPptxAsTemplate(file)
        }}
      />

      {(error || notice) && (
        <div className={cn(
          'mx-2 mt-2 flex items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-micro',
          error ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-border bg-accent/40 text-muted-foreground',
        )}>
          <span className="min-w-0 flex-1">{error || notice}</span>
          <button type="button" aria-label="关闭提示" onClick={() => { setError(''); setNotice(null) }}>×</button>
        </div>
      )}

      {panel === 'templates' ? (
        <div className="flex min-h-0 flex-1 flex-col pt-2">
          <div className="flex shrink-0 items-center gap-1 px-2 pb-1.5">
            {(['page', 'deck'] as const).map((mode) => (
              <Button
                key={mode}
                variant={templateMode === mode ? 'secondary' : 'ghost'}
                size="xs"
                onClick={() => setTemplateMode(mode)}
              >
                {mode === 'page' ? '插入单页' : '整份新建'}
              </Button>
            ))}
            <span className="ml-auto text-micro text-muted-foreground">
              {templateMode === 'page' ? '插到当前页之后' : '替换为新演示'}
            </span>
          </div>
          <DeckTemplateGallery
            mode={templateMode}
            aspect={deck.aspect}
            themeId={deck.themeId}
            previewWidth={hostRef.current?.clientWidth ?? 640}
            onApplyPack={applyTemplatePack}
            onApplyPage={applyTemplatePage}
            onImportTemplate={() => templateImportRef.current?.click()}
            busy={busy === 'template'}
          />
        </div>
      ) : presenting && slide ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-[var(--nd-paper-sunken)] p-4">
          <DeckSlideView
            slide={slide}
            aspect={deck.aspect}
            theme={theme}
            width={Math.min(stage.width, Math.max(320, (hostRef.current?.clientWidth ?? 720) - 32))}
          />
          <div className="flex items-center gap-2">
            <Button variant="outline" size="xs" disabled={slideIndex <= 0} onClick={() => deckState.selectSlide(deck.slides[slideIndex - 1]!.id)}>上一页</Button>
            <span className="text-micro tabular-nums text-muted-foreground">{slideIndex + 1} / {deck.slides.length}</span>
            <Button variant="outline" size="xs" disabled={slideIndex >= deck.slides.length - 1} onClick={() => deckState.selectSlide(deck.slides[slideIndex + 1]!.id)}>下一页</Button>
            <Button variant="ghost" size="xs" onClick={() => setPanel(null)}>退出</Button>
          </div>
          {slide.notes && <p className="max-h-24 max-w-xl overflow-auto whitespace-pre-wrap rounded-md border border-border/60 bg-background/70 p-2 text-micro text-muted-foreground">{slide.notes}</p>}
        </div>
      ) : (
        <div className={cn('flex min-h-0 flex-1 gap-2 pt-2', layoutMode === 'narrow' ? 'flex-col' : 'flex-row')}>
          <div className={cn('shrink-0', layoutMode === 'narrow' ? 'px-2' : layoutMode === 'medium' ? 'w-32 pl-2' : 'w-44 pl-2')}>
            <DeckSlideRail
              deck={deck}
              selectedSlideId={deckState.selectedSlideId}
              onSelect={deckState.selectSlide}
              onAdd={addSlide}
              onDuplicate={deckState.duplicateSlide}
              onRemove={deckState.removeSlide}
              onMove={deckState.moveSlide}
              orientation={layoutMode === 'narrow' ? 'horizontal' : 'vertical'}
              thumbnailWidth={layoutMode === 'narrow' ? 120 : layoutMode === 'medium' ? 104 : 152}
            />
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {slide && (
              <DeckStage
                deck={deck}
                slide={slide}
                selectedElementId={deckState.selectedElementId}
                onSelectElement={deckState.selectElement}
                onUpdateElement={(elementId, patch) => deckState.updateElement(elementId, patch, slide.id)}
                onBeginHistory={deckState.beginHistory}
                onNotice={setNotice}
              />
            )}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-2 py-1.5">
              <div className="flex flex-wrap items-center gap-1">
                <Button variant="ghost" size="xs" onClick={addAnnotationFromSelection}>
                  批注本页
                </Button>
                <Button variant="ghost" size="xs" onClick={pushDeckContext}>
                  加入对话引用
                </Button>
                {layoutMode !== 'wide' && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => setPanel(panel === 'inspector' ? null : 'inspector')}
                  >
                    {panel === 'inspector' ? '收起属性' : '属性'}
                  </Button>
                )}
              </div>
              <DeckPresenceBar revision={deck.revision} slides={deck.slides.length} />
            </div>
            <AnnotationTray sessionId={sessionId} filter={DECK_ANNOTATION_FILTER} title="演示批注" onNotice={setNotice} />
            {annotationTarget && (
              <div className="px-2 pb-2">
                <AnnotationComposer
                  title="演示批注"
                  location={annotationTarget.label}
                  quote={annotationTarget.quote}
                  onCancel={() => setAnnotationTarget(null)}
                  onSubmit={submitAnnotation}
                />
              </div>
            )}
          </div>
          {layoutMode === 'wide' && (
            <div className="w-64 shrink-0 border-l border-border">
              <DeckInspector
                deck={deck}
                slide={slide}
                element={element}
                onUpdateSlide={handleSlideUpdate}
                onUpdateElement={handleElementUpdate}
                onRemoveElement={() => { if (element && slide) deckState.removeElement(element.id, slide.id) }}
                onSelectElement={deckState.selectElement}
              />
            </div>
          )}
        </div>
      )}

      {layoutMode !== 'wide' && panel === 'inspector' && !presenting && (
        <div className="absolute inset-x-2 bottom-2 top-24 z-10 flex flex-col overflow-hidden rounded-lg border border-border bg-popover elev-2">
          <div className="flex shrink-0 items-center justify-between border-b border-border px-2 py-1.5">
            <span className="text-micro text-muted-foreground">属性</span>
            <Button variant="ghost" size="icon-xs" aria-label="关闭属性" onClick={() => setPanel(null)}>×</Button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DeckInspector
              deck={deck}
              slide={slide}
              element={element}
              onUpdateSlide={handleSlideUpdate}
              onUpdateElement={handleElementUpdate}
              onRemoveElement={() => { if (element && slide) deckState.removeElement(element.id, slide.id) }}
              onSelectElement={deckState.selectElement}
            />
          </div>
        </div>
      )}
    </div>
  )
}

export function deckPaneTitle(deck: DeckDoc | null): string {
  return deck ? `演示 · ${deck.title}` : '演示'
}
