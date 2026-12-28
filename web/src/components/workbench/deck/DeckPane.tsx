/**
 * 工作台「演示」面板：幻灯片列表 + 可编辑舞台 + 属性检查器。
 *
 * 用户直接编辑；Agent 经 deckAgentBridge 在同一份 DeckDoc 上增量操作；
 * 两者共享撤销栈与自动保存，导出时交给后端写原生 .pptx。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ClipboardCheck,
  Download,
  FileInput,
  ImagePlus,
  Save,
  LayoutTemplate,
  Loader2,
  Play,
  Plus,
  ScanLine,
  Redo2,
  Square,
  TriangleAlert,
  Undo2,
} from 'lucide-react'

import type { WorkbenchPaneProps } from '../paneProps'
import type { DeckAspect, DeckDoc, DeckThemeId } from '@/types/deck'
import type { DeckTemplatePack } from '@/types/deckTemplate'
import { useSaveSessionMaterial } from '@/hooks/useSaveSessionMaterial'
import { deckTheme } from '@/lib/deckThemes'
import { deckStageSize, slideTitle } from '@/lib/deckLayouts'
import { autoFixDeck } from '@/lib/deckPreflight'
import { chartEvidenceKey, deckDeliveryCheck } from '@/lib/deckComposition'
import { refreshGapText } from '@/lib/deckEvidenceLayouts'
import { deckToTemplatePack, saveCustomTemplatePack } from '@/lib/deckTemplateStore'
import { runbookSummary } from '@/lib/runbook'
import { renderDeckSlide, verifyPromotionRender } from '@/lib/deckSnapshot'
import { saveImageToLibrary, saveReferenceToLibrary } from '@/lib/assetActions'
import { readFileAsDataUrl } from '@/lib/assetImage'
import { buildDeckMaterialDraft } from './deckMaterial'
import { isDeliverableImage } from '@/lib/assetLibrary'
import { useTaskRunbooksStore } from '@/stores/taskRunbooks'; import { useRuntimeRunsStore } from '@/stores/runtimeRuns'
import { useDeck } from './useDeck'
import { normalizeDeckSessionKey, registerDeckAgent } from './deckAgentBridge'
import { DeckSlideRail } from './DeckSlideRail'
import { DeckInspector } from './DeckInspector'
import { DeckStage } from './DeckStage'
import { useDeckReflow } from './useDeckReflow'
import { DeckSlideView } from './DeckSlideView'
import { DeckPresenceBar } from './DeckPresenceBar'
import { DeckReviewAction, DeckReviewNote, useDeckReview } from './DeckReviewAction'
import { DeckSyncIndicator } from './DeckSyncIndicator'
import { DeckTemplateGallery } from './DeckTemplateGallery'
import { DeckEvidenceControls, useDeckEvidence } from './DeckEvidenceControls'
import { useAssetDelivery } from '../useAssetDelivery'
import { Button } from '@/components/ui/button'
import { api } from '@/api'
import { emitContextItem } from '@/context/contextBus'
import { normalizeContextItem } from '@/context/contextItems'
import { useAnnotationStore } from '@/stores/annotations'
import { useWorkbenchStore } from '@/stores/workbench'
import { AnnotationComposer } from '../AnnotationComposer'
import { AnnotationTray } from '../AnnotationTray'
import type { AnnotationTarget } from '@/context/annotations'
import { cn } from '@/lib/utils'

const DECK_ANNOTATION_FILTER = { surface: 'deck' as const }

export function DeckPane({ sessionId, visible }: WorkbenchPaneProps) {
  const sessionKey = normalizeDeckSessionKey(sessionId)
  const deckState = useDeck(sessionKey)
  const deck = deckState.deck
  const { sessionId: reviewSession, review: deckReview } = useDeckReview(sessionId, deck?.id)
  const [panel, setPanel] = useState<'inspector' | 'present' | 'templates' | 'preflight' | null>(null)
  const [templateMode, setTemplateMode] = useState<'deck' | 'page'>('page')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [evidenceOpen, setEvidenceOpen] = useState(false)
  const [noticeElementId, setNoticeElementId] = useState<string | null>(null)
  const [annotationTarget, setAnnotationTarget] = useState<AnnotationTarget | null>(null)
  const [layoutMode, setLayoutMode] = useState<'wide' | 'medium' | 'narrow'>('wide')
  const hostRef = useRef<HTMLDivElement>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const imageRef = useRef<HTMLInputElement>(null)
  const templateImportRef = useRef<HTMLInputElement>(null)
  const deckRef = useRef(deckState)
  deckRef.current = deckState
  const sessionMaterial = useSaveSessionMaterial(sessionId ?? '')

  const addAnnotation = useAnnotationStore((state) => state.addAnnotation)
  const setAnnotationStatus = useAnnotationStore((state) => state.setAnnotationStatus)

  const theme = deck ? deckTheme(deck.themeId) : deckTheme('midnight')
  const slide = deck?.slides.find((item) => item.id === deckState.selectedSlideId) ?? deck?.slides[0] ?? null
  const element = slide?.elements.find((item) => item.id === deckState.selectedElementId) ?? null
  const reflow = useDeckReflow(sessionId ?? undefined, deck, slide, visible, deckState.agentController.flushCanonical,
    deckState.commitCanonicalEdit, () => setNotice('排版已应用，可一键撤销'))
  const { status: evidenceStatus, refresh: refreshEvidence } = useDeckEvidence(sessionId, deck, visible)
  const evidenceTarget = useWorkbenchStore((state) => state.deckEvidenceTarget?.sessionId === sessionId ? state.deckEvidenceTarget : undefined)
  const evidencePages = useMemo(() => new Map(evidenceStatus?.slides.map((page) => [page.slideId, page])), [evidenceStatus])
  const pendingEvidencePages = useMemo(() => new Set(evidenceStatus?.slides.filter((page) => page.pending).map((page) => page.slideId)), [evidenceStatus])
  const openEvidence = (open: boolean) => {
    setNoticeElementId(null)
    setEvidenceOpen(open)
  }
  useEffect(() => { setEvidenceOpen(false); setNoticeElementId(null) }, [sessionId, deck?.id, visible])
  useEffect(() => {
    if (!visible || !evidenceTarget || deckState.loading) return
    const controller = new AbortController()
    const { deckId, slideId, itemKey, noticeKey } = evidenceTarget
    void (async () => {
      try {
        const status = await refreshEvidence(controller.signal)
        if (controller.signal.aborted) return
        const current = deckRef.current
        const item = status?.slides.find((page) => page.slideId === slideId)?.items
          .find((entry) => entry.key === itemKey && entry.noticeKey === noticeKey)
        const page = current.deck?.slides.find((entry) => entry.id === slideId)
        if (current.deck?.id !== deckId || !item || !page?.elements.some(({ id }) => id === item.elementId)) {
          throw new Error('演示或受影响页已变化，请重新查看资料提醒。')
        }
        setError('')
        setPanel(null)
        current.selectSlide(slideId)
        current.selectElement(item.elementId)
        setNoticeElementId(item.elementId)
        setEvidenceOpen(true)
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure))
      } finally {
        if (!controller.signal.aborted && useWorkbenchStore.getState().deckEvidenceTarget === evidenceTarget) {
          useWorkbenchStore.setState({ deckEvidenceTarget: undefined })
        }
      }
    })()
    return () => controller.abort()
  }, [deckState.loading, evidenceTarget, refreshEvidence, visible])
  const stage = deck ? deckStageSize(deck.aspect) : deckStageSize('16:9')
  /** 预检跟随文档实时计算：面板、工具条徽标与导出前的判断用同一份结果。 */
  const livePreflight = useMemo(() => (deck ? deckDeliveryCheck(deck) : null), [deck])
  const runbook = useMemo(() => (deck ? runbookSummary(deck.runbook, deck.revision) : null), [deck])

  useAssetDelivery('deck', sessionKey, Boolean(deck) && deckState.deckKey === sessionKey && !deckState.loading, (content) => {
    setError('')
    const current = deckRef.current.deck
    const targetSlideId = deckRef.current.selectedSlideId ?? current?.slides[0]?.id
    if (!current || !targetSlideId) {
      setError('演示文稿尚未就绪')
      return false
    }
    const stageSize = deckStageSize(current.aspect)
    let input: Record<string, unknown>
    if (content.kind === 'text') {
      input = {
        type: 'text',
        name: content.name,
        text: content.text,
        x: Math.round(stageSize.width * 0.1),
        y: Math.round(stageSize.height * 0.15),
        width: Math.round(stageSize.width * 0.8),
        height: Math.round(stageSize.height * 0.7),
        fontSize: 28,
      }
    } else {
      if (!isDeliverableImage(content)) {
        setError('图片超出演示支持的大小或格式')
        return false
      }
      const naturalWidth = Math.max(1, content.width ?? 4)
      const naturalHeight = Math.max(1, content.height ?? 3)
      const scale = Math.min((stageSize.width * 0.56) / naturalWidth, (stageSize.height * 0.6) / naturalHeight)
      const width = Math.max(48, Math.round(naturalWidth * scale))
      const height = Math.max(48, Math.round(naturalHeight * scale))
      input = {
        type: 'image',
        name: content.name,
        src: content.dataUrl,
        alt: content.name,
        fit: 'contain',
        ...(content.materialId ? { materialId: content.materialId } : {}),
        x: Math.round((stageSize.width - width) / 2),
        y: Math.round((stageSize.height - height) / 2),
        width,
        height,
      }
    }
    if (!deckRef.current.addElement(input, targetSlideId)) {
      setError('无法将内容放入当前页')
      return false
    }
    setNotice(`已将「${content.name}」插入当前页`)
    return true
  })

  useEffect(() => {
    if (!deck) return
    return registerDeckAgent(sessionKey, deckRef.current.agentController)
  }, [deck, sessionKey])

  useEffect(() => {
    if (!deck) return
    const summary = runbook
    if (!summary) return
    useTaskRunbooksStore.getState().register({
      surface: 'deck',
      sessionKey,
      title: deck.title,
      summary,
      updatedAt: deck.updatedAt,
    })
  }, [deck, runbook, sessionKey])

  useEffect(() => () => useTaskRunbooksStore.getState().clear('deck', sessionKey), [sessionKey])
  useEffect(() => { useRuntimeRunsStore.getState().setSyncStatus('deck', sessionKey, deckState.syncStatus) }, [deckState.syncStatus, sessionKey])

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
      // 预检：先自动收起溢出文字的字号，再有阻断项就明确停下（附原因与页号）。
      let ready = deck
      const fixed = deck.composed ? { deck, fixed: 0 } : autoFixDeck(deck)
      if (fixed.fixed > 0) {
        const committed = deckState.commit(() => ({ ...fixed.deck, updatedAt: Date.now() }))
        ready = committed ?? fixed.deck
      }
      const report = deckDeliveryCheck(ready)
      if (report.blockers.length > 0) {
        const first = report.blockers[0]!
        setPanel('preflight')
        setError(`预检未通过（${report.blockers.length} 项）：第 ${first.slideIndex + 1} 页 ${first.message}`)
        return
      }
      const roots = await api.listWorkspaceRoots()
      const root = roots.roots.find((item) => item.available !== false)
      await verifyPromotionRender(ready)
      const result = await api.exportDeck({
        deck: ready,
        ...(sessionId ? { sessionId } : {}),
        ...(root ? { rootId: root.id } : {}),
      })
      const notes = [
        report.warnings.length > 0 ? `预检提醒 ${report.warnings.length} 项` : '',
        fixed.fixed > 0 ? `已自动收起 ${fixed.fixed} 处溢出文字` : '',
        result.backupPath ? '已保留原文件副本' : '',
      ].filter(Boolean)
      try {
        await saveReferenceToLibrary({
          name: result.filename,
          mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          size: result.bytes,
          path: result.path,
          sourceKind: 'deck',
          sourceLabel: `演示 · ${ready.title}`,
          sourceKey: `deck-export:${result.path}`,
          ...(result.rootId ? { rootId: result.rootId } : {}),
        })
        notes.push('已收藏到资料库')
      } catch {
        // 收藏只做登记，导出文件本身已经写好。
      }
      setNotice(`已导出 ${result.filename}（${Math.max(1, Math.round(result.bytes / 1024))} KB）${notes.length ? `；${notes.join('；')}` : ''}`)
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

  /** 预检里的溢出文字一键收字号（与导出前的自动修复同一套逻辑）。 */
  function autoFixOverflow() {
    if (!deck) return
    const fixed = autoFixDeck(deck)
    if (fixed.fixed === 0) {
      setNotice('没有可自动修复的溢出文字')
      return
    }
    deckState.commit(() => ({ ...fixed.deck, updatedAt: Date.now() }))
    setNotice(`已自动收起 ${fixed.fixed} 处溢出文字的字号`)
  }

  async function saveCurrentSlideToLibrary() {
    if (!deck || !slide || busy || sessionMaterial.saving) return
    setBusy('slide-asset')
    try {
      const index = Math.max(0, deck.slides.findIndex((item) => item.id === slide.id))
      const snapshot = await renderDeckSlide(deck, slide, index)
      const safeTitle = deck.title.replace(/[\\/:*?"<>|]/g, '-').trim().slice(0, 80) || '演示'
      await saveImageToLibrary(snapshot.dataUrl, {
        name: `${safeTitle}-第${index + 1}页.png`,
        sourceKind: 'deck',
        sourceLabel: `演示 · ${deck.title} 第${index + 1}页`,
      })
      setNotice(`第 ${index + 1} 页已收藏到资料库`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }

  async function saveCurrentSelectionToSession() {
    if (!sessionId || !deck || !slide || busy || sessionMaterial.saving) return
    setError('')
    try {
      const saved = await sessionMaterial.save(() => {
        const current = deckRef.current
        if (current.deckKey !== sessionKey || current.loading) throw new Error('当前会话的演示尚未就绪')
        const currentDeck = current.deck
        const currentSlide = currentDeck?.slides.find((item) => item.id === current.selectedSlideId) ?? currentDeck?.slides[0]
        if (!currentDeck || !currentSlide) throw new Error('当前页尚未就绪')
        const currentElement = currentSlide.elements.find((item) => item.id === current.selectedElementId) ?? null
        return buildDeckMaterialDraft(currentDeck, currentSlide, currentElement)
      })
      if (saved) setNotice(`${element ? '选中内容' : '当前页'}已存到本会话资料`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /** 把本地图片放进当前页的图片槽位：已有图替换，纯文字页套用图文版式。 */
  async function insertSlideImage(file: File) {
    if (!deck || !slide) return
    setBusy('image')
    setError('')
    try {
      const dataUrl = await readFileAsDataUrl(file)
      if (!dataUrl) throw new Error('读取图片失败')
      if (dataUrl.length > 8_000_000) throw new Error('图片过大：请换一张小于约 5.8MB 的图片')
      const hadImage = slide.elements.some((item) => item.type === 'image')
      const result = deckState.applyOperations([{
        op: 'set_image',
        slideId: slide.id,
        image: { src: dataUrl, alt: file.name, fit: 'cover' },
      }], { history: true })
      if (!result?.changed) throw new Error('当前页未发生改动')
      setNotice(hadImage ? '已替换图片' : '已插入图片并套用图文版式')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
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
    <div ref={hostRef} className="relative flex min-h-0 flex-1 flex-col" data-deck-pane="true" data-deck-sync={deckState.syncStatus} data-deck-revision={deck.revision}
      aria-busy={reflow.phase === 'apply'}
      onClickCapture={(event) => { if (reflow.phase === 'apply') { event.preventDefault(); event.stopPropagation() } }}>
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-2 pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <input
            value={deck.title}
            readOnly={reflow.phase === 'apply'}
            aria-label="演示标题"
            maxLength={160}
            onChange={(event) => deckState.setTitle(event.target.value)}
            className="min-w-0 max-w-48 truncate rounded-md border border-transparent bg-transparent px-2.5 py-1.5 text-ui font-medium text-foreground outline-none transition-colors duration-fast hover:border-border/60 focus:border-link/60"
          />
          <span className="shrink-0 text-micro tabular-nums text-muted-foreground">
            {slideIndex + 1}/{deck.slides.length} · {deck.themeId}{runbook && runbook.researchCount > 0 ? ` · 研究${runbook.researchCount}` : ''}
          </span>
          <DeckSyncIndicator status={deckState.syncStatus} acceptRemote={deckState.acceptRemote} setError={setError} />
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button variant="ghost" size="icon-xs" aria-label="撤销" title="撤销（Ctrl+Z）" disabled={!deckState.canUndo} onClick={deckState.undo}>
            <Undo2 className="size-3.5" />
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="重做" title="重做（Ctrl+Shift+Z）" disabled={!deckState.canRedo} onClick={deckState.redo}>
            <Redo2 className="size-3.5" />
          </Button>
          <Button variant={reflow.active ? 'secondary' : 'ghost'} size="icon-xs" aria-label="局部改稿" title="框选对象交给 Pi 排版"
            aria-pressed={reflow.active} disabled={!sessionId || !slide || presenting || reflow.phase === 'apply'}
            onClick={() => reflow.toggle(element && !element.locked && !element.hidden ? element.id : null)}>
            <ScanLine className="size-3.5" />
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="添加文字" title="添加文字" onClick={addTextToSlide}>
            <Plus className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="插入或替换图片"
            title="插入或替换图片"
            disabled={busy === 'image'}
            onClick={() => imageRef.current?.click()}
          >
            {busy === 'image' ? <Loader2 className="size-3.5 animate-spin" /> : <ImagePlus className="size-3.5" />}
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
          <Button
            variant={panel === 'preflight' ? 'secondary' : 'ghost'}
            size="icon-xs"
            aria-label="导出预检"
            title={livePreflight && livePreflight.blockers.length > 0 ? `导出预检：${livePreflight.blockers.length} 项阻断` : '导出预检'}
            onClick={() => setPanel(panel === 'preflight' ? null : 'preflight')}
          >
            {livePreflight && livePreflight.blockers.length > 0
              ? <TriangleAlert className="size-3.5 text-destructive" />
              : <ClipboardCheck className="size-3.5" />}
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="导入 PPTX" title="导入 PPTX" disabled={busy === 'import'} onClick={() => importRef.current?.click()}>
            {busy === 'import' ? <Loader2 className="size-3.5 animate-spin" /> : <FileInput className="size-3.5" />}
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="导出 PPTX" title="导出 PPTX" disabled={busy === 'export'} onClick={() => void exportDeck()}>
            {busy === 'export' ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
          </Button>
          {reviewSession && <DeckReviewAction key={`${reviewSession}:${deck.id}`} sessionId={reviewSession} deck={deck}
            review={deckReview} disabled={Boolean(busy)} flush={deckState.agentController.flushCanonical}
            onBlocked={() => setPanel('preflight')} onError={setError} />}
        </div>
      </header>

      <DeckReviewNote review={deckReview} />
      {!!evidenceStatus?.notices.length && evidenceStatus.notices.map((notice) => {
        const affected = deck.slides.flatMap((page, index) => notice.slideIds.includes(page.id) ? [{ page, index }] : [])
        return affected.length > 0 && <div role="status" key={notice.key} data-deck-evidence-notice
          className="mx-2 mt-1 flex shrink-0 flex-wrap items-center gap-1 rounded border bg-muted/30 px-2 py-1 text-caption">
          <span className="min-w-0 break-all">{notice.path} 已更新</span>
          {affected.map(({ page, index }) => <Button key={page.id} variant="ghost" size="xs" onClick={() => {
            setPanel(null)
            deckState.selectSlide(page.id)
            const affectedItems = evidencePages.get(page.id)?.items.filter((item) => item.noticeKey === notice.key)
            const first = affectedItems?.find((item) => item.chartMismatch) ?? affectedItems?.[0]
            deckState.selectElement(first?.elementId ?? null)
            setNoticeElementId(first?.elementId ?? null)
            setEvidenceOpen(true)
          }}>第 {index + 1} 页待重查</Button>)}
        </div>
      })}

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
        ref={imageRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        className="hidden"
        aria-label="选择要插入的图片"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void insertSlideImage(file)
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

      {panel === 'preflight' ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="nd-eyebrow">导出预检 · {deck.slides.length} 页</span>
            <span className="text-micro text-muted-foreground">
              {livePreflight && livePreflight.blockers.length > 0 ? `阻断 ${livePreflight.blockers.length}` : '无阻断'} · 提醒 {livePreflight?.warnings.length ?? 0}
            </span>
          </div>
          {!livePreflight || livePreflight.issues.length === 0 ? (
            <p className="text-caption text-muted-foreground">检查通过：文字在框内、内容未出界、对比度与文案预算正常。</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {livePreflight.issues.slice(0, 60).map((issue, index) => (
                <li
                  key={`${issue.slideId}-${issue.code}-${issue.elementId ?? index}`}
                  className={cn(
                    'border-l-2 py-0.5 pl-2 text-micro',
                    issue.severity === 'block' ? 'border-destructive text-destructive' : 'border-border text-muted-foreground',
                  )}
                >
                  <span className="font-mono">第 {issue.slideIndex + 1} 页</span> · {issue.message}
                </li>
              ))}
            </ul>
          )}
          {livePreflight && (livePreflight.blockers.length > 0 || livePreflight.warnings.length > 0) && (
            <div className="flex flex-wrap items-center gap-2">
              {livePreflight.issues.some((issue) => issue.code === 'TEXT_OVERFLOW') && (
                <Button variant="outline" size="xs" onClick={autoFixOverflow}>自动收字号</Button>
              )}
              <span className="text-micro text-muted-foreground">阻断项未清零前导出会被拦下</span>
            </div>
          )}
        </div>
      ) : panel === 'templates' ? (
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
              pendingSlides={pendingEvidencePages}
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
                onNotice={setNotice}
                reflow={reflow.active ? { selected: reflow.selected, onChange: reflow.changeSelection, onExit: reflow.toggle,
                  readOnly: reflow.phase !== 'select', proposedSlide: reflow.proposedSlide } : undefined}
              />
            )}
            {reflow.active && <div className="shrink-0 space-y-1.5 border-t border-border px-2 py-1.5"
              onKeyDown={(event) => { if (event.key === 'Escape') reflow.toggle() }}>
              {reflow.phase === 'select' || reflow.phase === 'generate' ? <form className="flex flex-wrap items-center gap-1.5"
                onSubmit={(event) => { event.preventDefault(); void reflow.generate() }}>
                <span className="shrink-0 text-micro text-muted-foreground" aria-live="polite">已选 {reflow.selected.length} 个对象</span>
                <input value={reflow.instruction} onChange={(event) => reflow.setInstruction(event.target.value)} maxLength={1000}
                  disabled={reflow.phase === 'generate'} aria-label="排版要求" placeholder="例如：图表和数字顶对齐，拉开间距"
                  className="min-w-28 flex-1 rounded-md border border-border bg-background px-2 py-1 text-ui outline-none focus:border-link" />
                <Button type="submit" size="xs" disabled={reflow.phase === 'generate' || !reflow.selected.length || !reflow.instruction.trim()}>
                  {reflow.phase === 'generate' ? 'Pi 排版中…' : '交给 Pi 排版'}
                </Button>
                <Button type="button" variant="ghost" size="xs" onClick={() => reflow.toggle()}>取消</Button>
              </form> : <div className="flex flex-wrap items-center gap-1.5">
                <Button size="xs" variant={!reflow.showProposed ? 'secondary' : 'ghost'} aria-pressed={!reflow.showProposed}
                  onClick={() => reflow.setShowProposed(false)}>原稿</Button>
                <Button size="xs" variant={reflow.showProposed ? 'secondary' : 'ghost'} aria-pressed={reflow.showProposed} disabled={reflow.stale}
                  onClick={() => reflow.setShowProposed(true)}>改稿预览</Button>
                <Button size="xs" disabled={reflow.phase === 'apply' || reflow.stale} onClick={() => void reflow.apply()}>
                  {reflow.phase === 'apply' ? '应用中…' : '应用改稿'}
                </Button>
                <Button variant="ghost" size="xs" disabled={reflow.phase === 'apply'} onClick={reflow.discard}>放弃预览</Button>
              </div>}
              {(reflow.error || reflow.stale) && <p role="alert" className="text-micro text-destructive">
                {reflow.error || '演示文稿已变更，请放弃预览后重新生成。'}
              </p>}
            </div>}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-2 py-1.5">
              <div className="flex flex-wrap items-center gap-1">
                {sessionId && slide && <DeckEvidenceControls key={slide.id} sessionId={sessionId} deck={deck}
                  slide={slide} element={element} review={evidencePages.get(slide.id)} opened={evidenceOpen}
                  setOpened={openEvidence} noticeElementId={noticeElementId} refresh={refreshEvidence} flush={deckState.agentController.flushCanonical}
                  patchElement={(id, patch) => deckState.updateElement(id, patch, slide.id)}
                  patchGapTarget={(target) => {
                    deckState.commit((current) => {
                      if (current.id !== deck.id) return null
                      return { ...current, slides: current.slides.map((entry) => {
                        if (entry.id !== slide.id || !entry.gap) return entry
                        const next = { ...entry, gap: { ...entry.gap, target }, elements: entry.elements.map((item) => ({ ...item })) }
                        refreshGapText(next)
                        return next
                      }) }
                    })
                  }}
                  onChartVerified={(chartId, key) => {
                    deckState.commit((current) => {
                      if (current.id !== deck.id) return null
                      const page = current.slides.find(({ id }) => id === slide.id)
                      const chart = page?.elements.find(({ id }) => id === chartId)
                      if (chart?.type !== 'chart' || page?.chartEvidence === key || chartEvidenceKey(chart) !== key) return null
                      return { ...current, slides: current.slides.map((entry) => entry === page ? { ...entry, chartEvidence: key } : entry) }
                    }, { history: false })
                  }} />}
                <Button variant="ghost" size="xs" onClick={addAnnotationFromSelection}>
                  批注本页
                </Button>
                <Button variant="ghost" size="xs" onClick={pushDeckContext}>
                  加入对话引用
                </Button>
                <Button variant="ghost" size="xs" disabled={busy !== '' || sessionMaterial.saving}
                  aria-label="收藏到资料"
                  title="收藏当前页图片到资料库（跨会话可用）" onClick={() => void saveCurrentSlideToLibrary()}>
                  {busy === 'slide-asset' ? '保存中…' : '收藏到资料'}
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={!sessionId || busy !== '' || sessionMaterial.saving}
                  aria-label={element ? '存到本会话：选中内容' : '存到本会话：当前页'}
                  title={sessionId ? (element ? '将选中内容存到本会话资料（AI 可读、可溯源）' : '将当前页存到本会话资料（AI 可读、可溯源）') : '当前会话尚未就绪'}
                  onClick={() => void saveCurrentSelectionToSession()}
                >
                  {sessionMaterial.saving ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Save className="mr-1 size-3" />}
                  存到本会话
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
              <DeckPresenceBar revision={deck.revision} slides={deck.slides.length} summary={runbook} />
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
