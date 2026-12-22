/**
 * 单份演示文稿的 React 状态所有者：加载、撤销栈、自动保存与 Agent 控制器。
 * 纯文档规则在 lib/deck*.ts；这里只负责把状态、持久化与协作入口接起来。
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import type {
  DeckAspect,
  DeckDoc,
  DeckSlide,
  DeckSummary,
  DeckThemeId,
} from '@/types/deck'
import { DECK_MAX_SLIDES } from '@/types/deck'
import { createRunbookState, type RunbookState } from '@/lib/runbook'
import {
  applyDeckTheme,
  createDeckDoc,
  createSlideFromSeed,
  deckStageSize,
  normalizeDeckDoc,
  slideTitle,
} from '@/lib/deckLayouts'
import { deckTheme, isDeckThemeId } from '@/lib/deckThemes'
import { slideFromTemplate, deckTemplatePack } from '@/lib/deckTemplateRuntime'
import type { DeckTemplatePack } from '@/types/deckTemplate'
import {
  applyDeckOperations,
  summarizeDeck,
  type DeckApplyResult,
} from '@/lib/deckOperations'
import {
  deckExportName,
  deleteDeck,
  listDecks,
  loadActiveDeckId,
  loadDeck,
  saveActiveDeckId,
  saveDeck,
  summarizeDeckList,
} from '@/lib/deckStorage'

const MAX_HISTORY = 40
const deckCache = new Map<string, DeckDoc>()

interface HistoryState {
  undo: DeckDoc[]
  redo: DeckDoc[]
}

export interface DeckAgentController {
  getDeck: () => DeckDoc | null
  getSelectedSlideId: () => string | null
  getSelectedElementId: () => string | null
  createDeck: (params: Record<string, unknown>) => { deck: DeckDoc; summary: DeckSummary }
  importDeck: (raw: unknown) => { deck: DeckDoc; summary: DeckSummary }
  applyOperations: (operations: unknown, baseRevision?: number) => DeckApplyResult & { deck: DeckDoc; summary: DeckSummary }
  updaterunbook: (runbook: RunbookState) => DeckDoc
  exportSnapshot: () => { deck: DeckDoc; suggestedName: string }
  commitRemote: (deck: DeckDoc, baseUpdatedAt?: number | null) => boolean
  selectSlide: (slideId: string) => void
}

export interface DeckController {
  deck: DeckDoc | null
  loading: boolean
  deckKey: string
  decks: DeckSummary[]
  selectedSlideId: string | null
  selectedElementId: string | null
  canUndo: boolean
  canRedo: boolean
  selectSlide: (slideId: string) => void
  selectElement: (elementId: string | null) => void
  setTitle: (title: string) => void
  setTheme: (themeId: DeckThemeId) => void
  setAspect: (aspect: DeckAspect) => void
  addSlide: (seed?: Record<string, unknown>, afterSlideId?: string) => DeckSlide | null
  duplicateSlide: (slideId?: string) => void
  removeSlide: (slideId?: string) => void
  moveSlide: (slideId: string, toIndex: number) => void
  updateSlide: (slideId: string, patch: Record<string, unknown>) => void
  addElement: (element: Record<string, unknown>, slideId?: string) => string | null
  updateElement: (elementId: string, patch: Record<string, unknown>, slideId?: string) => void
  removeElement: (elementId: string, slideId?: string) => void
  applyOperations: (operations: unknown, options?: { history?: boolean; baseRevision?: number }) => DeckApplyResult | null
  commit: (
    recipe: (current: DeckDoc) => DeckDoc | null,
    options?: { history?: boolean },
  ) => DeckDoc | null
  beginHistory: () => void
  undo: () => void
  redo: () => void
  newDeck: (params?: { title?: string; subtitle?: string; themeId?: DeckThemeId; aspect?: DeckAspect; templateId?: string }) => DeckDoc
  applyTemplatePage: (pack: DeckTemplatePack, pageIndex: number, options?: { afterSlideId?: string; title?: string }) => DeckSlide | null
  switchDeck: (deckId: string) => Promise<void>
  importDeckDoc: (raw: unknown, sourcePath?: string) => DeckDoc
  deleteCurrentDeck: () => Promise<void>
  refreshDecks: () => Promise<void>
  agentController: DeckAgentController
}

function clip(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

function buildDeckFromCreate(params: Record<string, unknown>): DeckDoc {
  const template = deckTemplatePack(params.templateId)
  const title = clip(params.title, 160) || (template ? template.name : '未命名演示')
  const subtitle = clip(params.subtitle, 400)
  const aspect: DeckAspect = params.aspect === '4:3'
    ? '4:3'
    : params.aspect === '16:9' ? '16:9' : template?.aspect ?? '16:9'
  const themeId: DeckThemeId = isDeckThemeId(params.themeId)
    ? params.themeId
    : template?.themeId ?? 'midnight'
  const theme = deckTheme(themeId)
  const now = Date.now()
  const seeds = Array.isArray(params.slides) ? params.slides.slice(0, 40) : []
  let slides: DeckSlide[]
  if (seeds.length > 0) {
    slides = seeds.flatMap((seed) => {
      if (!seed || typeof seed !== 'object' || Array.isArray(seed)) return []
      return [createSlideFromSeed(seed as Record<string, unknown>, theme, aspect)]
    })
  } else if (template) {
    // 按模板建文档：整份模板铺开，第一页用用户给的标题。
    slides = template.pages.map((page, index) => slideFromTemplate(page, {
      aspect,
      themeId,
      sourceAspect: template.aspect,
      ...(index === 0 ? { title, ...(subtitle ? { subtitle } : {}) } : {}),
    }))
  } else {
    slides = []
  }
  if (slides.length === 0) {
    slides = [createSlideFromSeed({
      layout: 'cover',
      title,
      ...(subtitle ? { subtitle } : {}),
      notes: '双击文字直接编辑；让 Maxma 继续生成或选中元素后修改。',
    }, theme, aspect)]
  }
  return normalizeDeckDoc({
    version: 1,
    id: `deck_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`,
    title,
    aspect,
    themeId,
    slides,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    runbook: createRunbookState('guided'),
  })
}

function upsertSummary(list: DeckSummary[], deck: DeckDoc): DeckSummary[] {
  const next: DeckSummary = {
    deckId: deck.id,
    title: deck.title,
    aspect: deck.aspect,
    themeId: deck.themeId,
    revision: deck.revision,
    updatedAt: deck.updatedAt,
    slideCount: deck.slides.length,
    slides: [],
  }
  return [next, ...list.filter((item) => item.deckId !== deck.id)]
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function useDeck(sessionKey: string): DeckController {
  const key = sessionKey || 'global'
  const [deck, setDeck] = useState<DeckDoc | null>(null)
  const [deckKey, setDeckKey] = useState('')
  const [loading, setLoading] = useState(true)
  const [decks, setDecks] = useState<DeckSummary[]>([])
  const [selectedSlideId, setSelectedSlideId] = useState<string | null>(null)
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null)
  const [history, setHistory] = useState<HistoryState>({ undo: [], redo: [] })

  const deckRef = useRef<DeckDoc | null>(null)
  const keyRef = useRef('')
  const selectedSlideRef = useRef<string | null>(null)
  const selectedElementRef = useRef<string | null>(null)
  const historyRef = useRef<HistoryState>({ undo: [], redo: [] })

  useEffect(() => { selectedSlideRef.current = selectedSlideId }, [selectedSlideId])
  useEffect(() => { selectedElementRef.current = selectedElementId }, [selectedElementId])

  const setHistoryState = useCallback((next: HistoryState) => {
    historyRef.current = next
    setHistory(next)
  }, [])

  const publish = useCallback((next: DeckDoc, options?: { keepSelection?: boolean }) => {
    deckRef.current = next
    deckCache.set(keyRef.current, next)
    setDeck(next)
    if (!options?.keepSelection) {
      const slideId = selectedSlideRef.current
      const exists = slideId && next.slides.some((slide) => slide.id === slideId)
      const nextSlideId = exists ? slideId : next.slides[0]?.id ?? null
      if (nextSlideId !== selectedSlideRef.current) {
        selectedSlideRef.current = nextSlideId
        setSelectedSlideId(nextSlideId)
      }
      const elementId = selectedElementRef.current
      const slide = next.slides.find((item) => item.id === nextSlideId)
      const elementExists = elementId && slide?.elements.some((element) => element.id === elementId)
      if (!elementExists && elementId) {
        selectedElementRef.current = null
        setSelectedElementId(null)
      }
    }
    setDecks((current) => upsertSummary(current, next))
  }, [])

  const selectSlide = useCallback((slideId: string) => {
    const current = deckRef.current
    if (!current || !current.slides.some((slide) => slide.id === slideId)) return
    selectedSlideRef.current = slideId
    setSelectedSlideId(slideId)
    selectedElementRef.current = null
    setSelectedElementId(null)
  }, [])

  const selectElement = useCallback((elementId: string | null) => {
    selectedElementRef.current = elementId
    setSelectedElementId(elementId)
  }, [])

  const pushHistory = useCallback((current: DeckDoc) => {
    const state = historyRef.current
    setHistoryState({
      undo: [...state.undo.slice(-(MAX_HISTORY - 1)), current],
      redo: [],
    })
  }, [setHistoryState])

  const beginHistory = useCallback(() => {
    if (deckRef.current) pushHistory(deckRef.current)
  }, [pushHistory])

  const mutate = useCallback((
    recipe: (current: DeckDoc) => DeckDoc | null,
    options?: { history?: boolean; revisioned?: boolean },
  ): DeckDoc | null => {
    const current = deckRef.current
    if (!current) return null
    const produced = recipe(current)
    if (!produced || produced === current) return null
    const next = options?.revisioned
      ? { ...produced, updatedAt: Date.now() }
      : {
          ...produced,
          revision: current.revision + 1,
          updatedAt: Date.now(),
        }
    if (options?.history !== false) pushHistory(current)
    publish(next)
    return next
  }, [publish, pushHistory])

  const commit = useCallback((
    recipe: (current: DeckDoc) => DeckDoc | null,
    options?: { history?: boolean },
  ) => mutate(recipe, options), [mutate])

  const loadDeckIntoState = useCallback((next: DeckDoc, selection?: string | null) => {
    deckRef.current = next
    deckCache.set(keyRef.current, next)
    setDeck(next)
    setDeckKey(keyRef.current)
    const slideId = selection && next.slides.some((slide) => slide.id === selection)
      ? selection
      : next.slides[0]?.id ?? null
    selectedSlideRef.current = slideId
    selectedElementRef.current = null
    setSelectedSlideId(slideId)
    setSelectedElementId(null)
    setHistoryState({ undo: [], redo: [] })
    setDecks((current) => upsertSummary(current, next))
  }, [setHistoryState])

  // 切换会话键：保存上一份，恢复该会话最后打开的 deck；没有就建一份默认文档。
  useEffect(() => {
    const previousKey = keyRef.current
    const previousDeck = deckRef.current
    if (previousKey && previousKey !== key && previousDeck) {
      void saveDeck(previousDeck)
    }
    keyRef.current = key
    let cancelled = false
    deckRef.current = null
    setDeck(null)
    setDeckKey('')
    setLoading(true)
    setSelectedSlideId(null)
    setSelectedElementId(null)
    setHistoryState({ undo: [], redo: [] })

    const cached = deckCache.get(key)
    if (cached) {
      loadDeckIntoState(cached)
      setLoading(false)
      void listDecks().then((items) => { if (!cancelled) setDecks(items) })
      return () => { cancelled = true }
    }

    void (async () => {
      const activeId = loadActiveDeckId(key)
      let loaded = activeId ? await loadDeck(activeId) : null
      if (!loaded) {
        const list = await listDecks()
        if (list.length > 0) loaded = await loadDeck(list[0]!.deckId)
      }
      if (cancelled) return
      const next = loaded ?? createDeckDoc()
      if (!loaded) {
        saveActiveDeckId(key, next.id)
        void saveDeck(next)
      }
      loadDeckIntoState(next)
      setLoading(false)
      void listDecks().then((items) => { if (!cancelled) setDecks(items) })
    })()
    return () => { cancelled = true }
  }, [key, loadDeckIntoState, setHistoryState])

  // 防抖落盘：每次修改 420ms 后写入 IndexedDB；组件卸载/切换时立即保存。
  useEffect(() => {
    if (!deck || loading) return
    const timer = window.setTimeout(() => { void saveDeck(deck) }, 420)
    return () => window.clearTimeout(timer)
  }, [deck, loading])

  useEffect(() => {
    return () => {
      const latest = deckRef.current
      if (latest) void saveDeck(latest)
    }
  }, [])

  const titleHistoryAtRef = useRef(0)

  const setTitle = useCallback((title: string) => {
    const next = clip(title, 160)
    if (!next) return
    // 连续打字只在第一次压历史：否则撤销要按 30 次才回到原标题。
    const now = Date.now()
    const groupHistory = now - titleHistoryAtRef.current > 800
    if (groupHistory) titleHistoryAtRef.current = now
    mutate(
      (current) => (current.title === next ? null : { ...current, title: next }),
      { history: groupHistory },
    )
  }, [mutate])

  const setTheme = useCallback((themeId: DeckThemeId) => {
    mutate((current) => applyDeckTheme(current, themeId), { history: true })
  }, [mutate])

  const setAspect = useCallback((aspect: DeckAspect) => {
    mutate((current) => {
      if (current.aspect === aspect) return null
      // 保持逻辑坐标不变，仅切换画布比例；需要重排的页面由用户或 Agent 调整。
      return { ...current, aspect, slides: current.slides.map((slide) => ({ ...slide })) }
    }, { history: true })
  }, [mutate])

  const applyOperations = useCallback((
    operations: unknown,
    options?: { history?: boolean; baseRevision?: number },
  ): DeckApplyResult | null => {
    const current = deckRef.current
    if (!current) return null
    const result = applyDeckOperations(current, operations, {
      ...(typeof options?.baseRevision === 'number' ? { baseRevision: options.baseRevision } : {}),
      defaultSlideId: selectedSlideRef.current,
    })
    if (!result.changed) return result
    if (options?.history !== false) pushHistory(current)
    const next = { ...result.deck, updatedAt: Date.now() }
    if (result.selectedSlideId && next.slides.some((slide) => slide.id === result.selectedSlideId)) {
      selectedSlideRef.current = result.selectedSlideId
      setSelectedSlideId(result.selectedSlideId)
    }
    const addedElementId = result.addedElementIds[result.addedElementIds.length - 1]
    if (addedElementId) {
      selectedElementRef.current = addedElementId
      setSelectedElementId(addedElementId)
    }
    publish(next)
    return { ...result, deck: next }
  }, [publish, pushHistory])

  const addSlide = useCallback((seed?: Record<string, unknown>, afterSlideId?: string): DeckSlide | null => {
    const current = deckRef.current
    if (!current) return null
    try {
      const result = applyOperations([{
        op: 'add_slide',
        ...(seed ?? {}),
        ...(afterSlideId ? { afterSlideId } : {}),
      }])
      const slideId = result?.addedSlideIds[0]
      return result?.deck.slides.find((slide) => slide.id === slideId) ?? null
    } catch {
      return null
    }
  }, [applyOperations])

  const duplicateSlide = useCallback((slideId?: string) => {
    const target = slideId ?? selectedSlideRef.current
    if (!target) return
    try { applyOperations([{ op: 'duplicate_slide', slideId: target }]) } catch { /* noop */ }
  }, [applyOperations])

  const removeSlide = useCallback((slideId?: string) => {
    const target = slideId ?? selectedSlideRef.current
    if (!target) return
    try { applyOperations([{ op: 'remove_slide', slideId: target }]) } catch { /* noop */ }
  }, [applyOperations])

  const moveSlide = useCallback((slideId: string, toIndex: number) => {
    try { applyOperations([{ op: 'move_slide', slideId, toIndex }]) } catch { /* noop */ }
  }, [applyOperations])

  const updateSlide = useCallback((slideId: string, patch: Record<string, unknown>) => {
    try { applyOperations([{ op: 'update_slide', slideId, patch }]) } catch { /* noop */ }
  }, [applyOperations])

  const addElement = useCallback((element: Record<string, unknown>, slideId?: string): string | null => {
    const target = slideId ?? selectedSlideRef.current
    if (!target) return null
    try {
      const result = applyOperations([{ op: 'add_element', slideId: target, element }])
      const id = result?.addedElementIds[0] ?? null
      if (id) selectElement(id)
      return id
    } catch {
      return null
    }
  }, [applyOperations, selectElement])

  const updateElement = useCallback((elementId: string, patch: Record<string, unknown>, slideId?: string) => {
    const target = slideId ?? selectedSlideRef.current
    if (!target) return
    try { applyOperations([{ op: 'update_element', slideId: target, elementId, patch }]) } catch { /* noop */ }
  }, [applyOperations])

  const removeElement = useCallback((elementId: string, slideId?: string) => {
    const target = slideId ?? selectedSlideRef.current
    if (!target) return
    try {
      applyOperations([{ op: 'remove_element', slideId: target, elementId }])
      if (selectedElementRef.current === elementId) selectElement(null)
    } catch { /* noop */ }
  }, [applyOperations, selectElement])

  const undo = useCallback(() => {
    const current = deckRef.current
    const state = historyRef.current
    const previous = state.undo[state.undo.length - 1]
    if (!current || !previous) return
    setHistoryState({ undo: state.undo.slice(0, -1), redo: [...state.redo.slice(-(MAX_HISTORY - 1)), current] })
    publish({ ...previous, revision: current.revision + 1, updatedAt: Date.now() })
  }, [publish, setHistoryState])

  const redo = useCallback(() => {
    const current = deckRef.current
    const state = historyRef.current
    const next = state.redo[state.redo.length - 1]
    if (!current || !next) return
    setHistoryState({ undo: [...state.undo.slice(-(MAX_HISTORY - 1)), current], redo: state.redo.slice(0, -1) })
    publish({ ...next, revision: current.revision + 1, updatedAt: Date.now() })
  }, [publish, setHistoryState])

  const switchDeck = useCallback(async (deckId: string) => {
    if (!deckId || deckId === deckRef.current?.id) return
    const current = deckRef.current
    if (current) await saveDeck(current)
    const loaded = await loadDeck(deckId)
    if (!loaded) return
    saveActiveDeckId(keyRef.current, loaded.id)
    loadDeckIntoState(loaded)
    void saveDeck(loaded)
  }, [loadDeckIntoState])

  const newDeck = useCallback((params?: {
    title?: string
    subtitle?: string
    themeId?: DeckThemeId
    aspect?: DeckAspect
    templateId?: string
  }) => {
    const current = deckRef.current
    if (current) void saveDeck(current)
    // 带模板时走 buildDeckFromCreate：它会按模板铺开整份页面。
    const next = params?.templateId
      ? buildDeckFromCreate(params as Record<string, unknown>)
      : createDeckDoc(params ?? {})
    saveActiveDeckId(keyRef.current, next.id)
    loadDeckIntoState(next)
    void saveDeck(next)
    return next
  }, [loadDeckIntoState])

  /**
   * 把模板页插到当前页之后。
   *
   * 走 commit 而不是直接改 slides：模板页同样是普通 DeckSlide，插入后立刻进入
   * 撤销栈与自动保存，用户能一键撤回。文本槽用当前页标题兜底，避免插进来一整页
   * 占位文案。
   */
  const applyTemplatePage = useCallback((
    pack: DeckTemplatePack,
    pageIndex: number,
    options?: { afterSlideId?: string; title?: string },
  ): DeckSlide | null => {
    const page = pack.pages[pageIndex]
    if (!page) return null
    const current = deckRef.current
    if (!current) return null
    const afterSlideId = options?.afterSlideId ?? selectedSlideRef.current ?? undefined
    const title = clip(options?.title, 220) || undefined
    const slide = slideFromTemplate(page, {
      aspect: current.aspect,
      themeId: current.themeId,
      sourceAspect: pack.aspect,
      ...(title ? { title } : {}),
    })
    const next = commit((deckNow) => {
      if (deckNow.slides.length >= DECK_MAX_SLIDES) return null
      const slides = [...deckNow.slides]
      let insertAt = slides.length
      if (afterSlideId) {
        const found = slides.findIndex((item) => item.id === afterSlideId)
        if (found >= 0) insertAt = found + 1
      }
      slides.splice(insertAt, 0, slide)
      return { ...deckNow, slides, revision: deckNow.revision + 1 }
    })
    if (!next) return null
    selectSlide(slide.id)
    return slide
  }, [commit, selectSlide])

  const importDeckDoc = useCallback((raw: unknown, sourcePath?: string): DeckDoc => {
    const normalized = normalizeDeckDoc(raw)
    const next: DeckDoc = {
      ...normalized,
      revision: normalized.revision + 1,
      updatedAt: Date.now(),
      ...(sourcePath ? { sourcePath } : {}),
    }
    const current = deckRef.current
    if (current) void saveDeck(current)
    saveActiveDeckId(keyRef.current, next.id)
    loadDeckIntoState(next)
    void saveDeck(next)
    return next
  }, [loadDeckIntoState])

  const deleteCurrentDeck = useCallback(async () => {
    const current = deckRef.current
    if (!current) return
    await deleteDeck(current.id)
    deckCache.delete(current.id)
    const remaining = await listDecks()
    if (remaining.length > 0) {
      const loaded = await loadDeck(remaining[0]!.deckId)
      if (loaded) {
        saveActiveDeckId(keyRef.current, loaded.id)
        loadDeckIntoState(loaded)
        setDecks(remaining)
        return
      }
    }
    const fresh = createDeckDoc()
    saveActiveDeckId(keyRef.current, fresh.id)
    loadDeckIntoState(fresh)
    void saveDeck(fresh)
    setDecks(summarizeDeckList([fresh]))
  }, [loadDeckIntoState])

  const refreshDecks = useCallback(async () => {
    setDecks(await listDecks())
  }, [])

  // Agent 控制器：始终读取 ref，避免异步命令拿到旧 React 闭包。
  const controllerRef = useRef<DeckAgentController>({
    getDeck: () => deckRef.current,
    getSelectedSlideId: () => selectedSlideRef.current,
    getSelectedElementId: () => selectedElementRef.current,
    createDeck: (params) => {
      const current = deckRef.current
      if (current) void saveDeck(current)
      const next = buildDeckFromCreate(params)
      saveActiveDeckId(keyRef.current, next.id)
      loadDeckIntoState(next)
      void saveDeck(next)
      return { deck: next, summary: summarizeDeck(next, selectedSlideRef.current) }
    },
    importDeck: (raw) => {
      const next = importDeckDoc(raw)
      return { deck: next, summary: summarizeDeck(next, selectedSlideRef.current) }
    },
    applyOperations: (operations, baseRevision) => {
      const result = applyOperations(operations, {
        history: true,
        ...(typeof baseRevision === 'number' ? { baseRevision } : {}),
      })
      if (!result) throw new Error('演示文稿尚未加载')
      return { ...result, summary: summarizeDeck(result.deck, selectedSlideRef.current) }
    },
    updaterunbook: (runbook) => {
      const current = deckRef.current
      if (!current) throw new Error('演示文稿尚未加载')
      const updated: DeckDoc = { ...current, runbook, updatedAt: Date.now() }
      publish(updated)
      return updated
    },
    exportSnapshot: () => {
      const current = deckRef.current
      if (!current) throw new Error('演示文稿尚未加载')
      return { deck: current, suggestedName: deckExportName(current) }
    },
    commitRemote: (candidate, baseUpdatedAt) => {
      const current = deckRef.current
      if (!current || !candidate || candidate.id !== current.id) return false
      if (typeof baseUpdatedAt === 'number' && Number.isFinite(baseUpdatedAt)) {
        if (current.updatedAt !== baseUpdatedAt) return false
      } else if (candidate.updatedAt <= current.updatedAt) {
        return false
      }
      publish(candidate)
      return true
    },
    selectSlide,
  })

  useEffect(() => {
    controllerRef.current = {
      ...controllerRef.current,
      selectSlide,
    }
  }, [selectSlide])

  const canUndo = history.undo.length > 0
  const canRedo = history.redo.length > 0

  return {
    deck,
    loading,
    deckKey,
    decks,
    selectedSlideId,
    selectedElementId,
    canUndo,
    canRedo,
    selectSlide,
    selectElement,
    setTitle,
    setTheme,
    setAspect,
    addSlide,
    duplicateSlide,
    removeSlide,
    moveSlide,
    updateSlide,
    addElement,
    updateElement,
    removeElement,
    applyOperations,
    commit,
    beginHistory,
    undo,
    redo,
    newDeck,
    applyTemplatePage,
    switchDeck,
    importDeckDoc,
    deleteCurrentDeck,
    refreshDecks,
    agentController: controllerRef.current,
  }
}

export { deckStageSize, slideTitle }
