/**
 * 演示文稿的 Agent 通道：sidecar 发 deck_command → 当前会话的真实 DeckPane 执行
 * → 通过同一会话 WS 回 deck_agent_result；应用结果再广播给其它窗口。
 *
 * 多窗口同一条命令只执行一次：Web Locks 串行化 + localStorage request_id 去重。
 */
import { windowId } from '@/lib/windowId'
import { useSessionStore } from '@/stores/session'
import { useWorkbenchStore } from '@/stores/workbench'
import type { DeckDoc, DeckSummary } from '@/types/deck'
import { normalizeDeckDoc } from '@/lib/deckLayouts'
import { summarizeDeck } from '@/lib/deckOperations'
import { auditDeck } from '@/lib/deckAudit'
import { preflightDeck } from '@/lib/deckPreflight'
import { renderDeckSlides } from '@/lib/deckSnapshot'
import { iconPngDataUrl, searchDeckIcons } from '@/lib/deckIcons'
import { deckTheme } from '@/lib/deckThemes'
import {
  RUNBOOK_OPERATIONS,
  applyRunbookOperation,
  buildBlockers,
  exportBlockers,
  markRunbookReviewed,
  runbookSummary,
  type RunbookSummary,
} from '@/lib/runbook'
import type { DeckAgentController } from './useDeck'

const CONTROLLER_WAIT_MS = 6_000
const POLL_INTERVAL_MS = 50
const HANDLED_KEY_PREFIX = 'maxma.deck.handled.'
const HANDLED_TTL_MS = 5 * 60 * 1000

type DeckAgentResponse =
  | { ok: true; result: unknown }
  | { ok: false; error: string }

const controllers = new Map<string, DeckAgentController>()

export function normalizeDeckSessionKey(sessionId: unknown): string {
  return typeof sessionId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(sessionId)
    ? sessionId
    : 'global'
}

function currentSessionKey(): string {
  return useSessionStore.getState().sessionId || 'global'
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

export function registerDeckAgent(sessionKey: string, controller: DeckAgentController): () => void {
  controllers.set(sessionKey, controller)
  return () => {
    if (controllers.get(sessionKey) === controller) controllers.delete(sessionKey)
  }
}

async function ensureDeckReady(sessionKey: string): Promise<DeckAgentController> {
  const active = normalizeDeckSessionKey(currentSessionKey())
  if (sessionKey !== active) {
    throw new Error(`演示文稿只允许操作当前会话（当前 ${active.slice(0, 8)}，请求 ${sessionKey.slice(0, 8)}）`)
  }
  const existing = controllers.get(sessionKey)
  if (existing) return existing

  const workbench = useWorkbenchStore.getState()
  if (!workbench.isOpen) workbench.open()
  workbench.setTab('deck', sessionKey === 'global' ? undefined : sessionKey)

  const deadline = Date.now() + CONTROLLER_WAIT_MS
  while (Date.now() < deadline) {
    const controller = controllers.get(sessionKey)
    if (controller) return controller
    await sleep(POLL_INTERVAL_MS)
  }
  throw new Error('演示面板未能在 6 秒内就绪；请确认右侧工作台可用后重试')
}

function publicSummary(deck: DeckDoc, summary: DeckSummary): DeckSummary {
  return { ...summary, deckId: deck.id, revision: deck.revision }
}

function runbookOf(deck: DeckDoc | null | undefined): RunbookSummary | null {
  return deck ? runbookSummary(deck.runbook, deck.revision) : null
}

function isrunbookOp(operation: unknown): boolean {
  return Boolean(
    operation
    && typeof operation === 'object'
    && !Array.isArray(operation)
    && RUNBOOK_OPERATIONS.has(String((operation as { op?: unknown }).op ?? '')),
  )
}

const CONTENT_OPS = new Set([
  'add_slide',
  'add_template_page',
  'add_image',
  'add_icon',
  'add_table',
  'add_element',
])

async function prepareDeckOperations(operations: unknown, deck: DeckDoc): Promise<unknown> {
  if (!Array.isArray(operations)) return operations
  const theme = deckTheme(deck.themeId)
  const out: unknown[] = []
  for (const operation of operations) {
    if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
      out.push(operation)
      continue
    }
    const record = operation as Record<string, unknown>
    if (record.op !== 'add_icon') {
      out.push(operation)
      continue
    }
    const icon = typeof record.icon === 'string' ? record.icon.trim() : ''
    const slideId = typeof record.slideId === 'string' ? record.slideId : ''
    const size = typeof record.size === 'number' && Number.isFinite(record.size) ? Math.max(16, Math.min(400, record.size)) : 64
    const color = typeof record.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(record.color) ? record.color : theme.accent
    const src = await iconPngDataUrl(icon, color, 256)
    out.push({
      op: 'add_element',
      slideId,
      element: {
        type: 'image',
        name: `icon-${icon}`,
        src,
        alt: icon,
        x: typeof record.x === 'number' ? record.x : 88,
        y: typeof record.y === 'number' ? record.y : 180,
        width: size,
        height: size,
        fit: 'contain',
      },
    })
  }
  return out
}

async function executeDeckAgentAction(
  action: unknown,
  args: unknown,
  sessionKeyInput?: unknown,
): Promise<DeckAgentResponse> {
  const sessionKey = normalizeDeckSessionKey(sessionKeyInput ?? currentSessionKey())
  if (typeof action !== 'string' || !['create', 'read', 'apply', 'export', 'import', 'render', 'icons'].includes(action)) {
    return { ok: false, error: `未知演示动作 ${String(action)}` }
  }
  try {
    const controller = await ensureDeckReady(sessionKey)
    const rawArgs = args && typeof args === 'object' && !Array.isArray(args)
      ? args as Record<string, unknown>
      : {}
    if (action === 'create') {
      const created = controller.createDeck(rawArgs)
      return {
        ok: true,
        result: {
          deckId: created.deck.id,
          title: created.deck.title,
          revision: created.deck.revision,
          summary: publicSummary(created.deck, created.summary),
          designReview: auditDeck(created.deck),
          runbook: runbookOf(created.deck),
          deck: created.deck,
        },
      }
    }
    if (action === 'read') {
      const deck = controller.getDeck()
      if (!deck) throw new Error('演示文稿尚未加载')
      const summary = summarizeDeck(deck, controller.getSelectedSlideId())
      return { ok: true, result: { ...summary, designReview: auditDeck(deck), runbook: runbookOf(deck) } }
    }
    if (action === 'apply') {
      let before = controller.getDeck()
      if (!before) throw new Error('演示文稿尚未加载')
      const baseRevision = typeof rawArgs.baseRevision === 'number' && Number.isFinite(rawArgs.baseRevision)
        ? rawArgs.baseRevision
        : undefined
      const baseUpdatedAt = before.updatedAt
      const rawList = Array.isArray(rawArgs.operations) ? rawArgs.operations : []
      const runbookOps = rawList.filter(isrunbookOp)
      const contentOps = rawList.filter((item) => !isrunbookOp(item))
      if (runbookOps.length > 0) {
        let nextrunbook = before.runbook
        for (const operation of runbookOps) {
          nextrunbook = applyRunbookOperation(nextrunbook, operation as Record<string, unknown>)
        }
        before = controller.updaterunbook(nextrunbook!)
      }
      if (contentOps.some((item) => CONTENT_OPS.has(String((item as { op?: unknown } | null)?.op ?? '')))) {
        const blockers = buildBlockers(before.runbook)
        if (blockers.length > 0) {
          throw new Error(blockers.map((item) => item.message).join('；'))
        }
      }
      const operations = await prepareDeckOperations(contentOps, before)
      let result: {
        changed: boolean
        addedSlideIds: string[]
        addedElementIds: string[]
        touchedSlideIds: string[]
        selectedSlideId: string | null
        messages: string[]
        revision: number
        summary: DeckSummary
        deck: DeckDoc
      }
      if (Array.isArray(operations) && operations.length === 0) {
        const current = controller.getDeck() ?? before
        const selected = controller.getSelectedSlideId()
        result = {
          changed: runbookOps.length > 0,
          addedSlideIds: [],
          addedElementIds: [],
          touchedSlideIds: [],
          selectedSlideId: selected,
          messages: runbookOps.length > 0 ? ['工作流已更新'] : [],
          revision: current.revision,
          summary: summarizeDeck(current, selected),
          deck: current,
        }
      } else {
        const applied = controller.applyOperations(operations, baseRevision)
        if (!applied) throw new Error('演示文稿尚未加载')
        result = applied as unknown as typeof result
      }
      return {
        ok: true,
        result: {
          changed: result.changed,
          addedSlideIds: result.addedSlideIds,
          addedElementIds: result.addedElementIds,
          touchedSlideIds: result.touchedSlideIds,
          selectedSlideId: result.selectedSlideId,
          messages: result.messages,
          revision: result.deck.revision,
          summary: publicSummary(result.deck, result.summary),
          designReview: auditDeck(result.deck),
          runbook: runbookOf(result.deck),
          baseUpdatedAt,
          deck: result.deck,
        },
      }
    }
    if (action === 'icons') {
      const query = typeof rawArgs.query === 'string' ? rawArgs.query : ''
      return { ok: true, result: { icons: searchDeckIcons(query, 12) } }
    }
    if (action === 'render') {
      const deck = controller.getDeck()
      if (!deck) throw new Error('演示文稿尚未加载')
      const scale = typeof rawArgs.scale === 'number' && Number.isFinite(rawArgs.scale)
        ? Math.min(2, Math.max(1, rawArgs.scale))
        : 1.25
      const slides = await renderDeckSlides(deck, rawArgs.indexes, scale)
      const latest = controller.getDeck() ?? deck
      const reviewed = controller.updaterunbook(markRunbookReviewed(latest.runbook, deck.revision))
      return {
        ok: true,
        result: {
          deckId: deck.id,
          revision: deck.revision,
          slides,
          runbook: runbookOf(reviewed),
        },
      }
    }
    if (action === 'export') {
      const snapshot = controller.exportSnapshot()
      const report = preflightDeck(snapshot.deck)
      const RunbookBlockers = exportBlockers(snapshot.deck.runbook, snapshot.deck.revision)
      return {
        ok: true,
        result: {
          deck: snapshot.deck,
          suggestedName: snapshot.suggestedName,
          slides: snapshot.deck.slides.length,
          preflight: {
            blockers: [
              ...report.blockers.slice(0, 6).map(({ code, slideIndex, message }) => ({ code, slideIndex, message })),
              ...RunbookBlockers.map((item) => ({ code: item.code, slideIndex: -1, message: item.message })),
            ],
            blockerCount: report.blockers.length + RunbookBlockers.length,
            warningCount: report.warnings.length,
          },
          designReview: auditDeck(snapshot.deck),
          runbook: runbookOf(snapshot.deck),
        },
      }
    }
    // import
    const rawDeck = rawArgs.deck
    const normalized = normalizeDeckDoc(rawDeck)
    const imported = controller.importDeck(normalized)
    return {
      ok: true,
      result: {
        deckId: imported.deck.id,
        title: imported.deck.title,
        revision: imported.deck.revision,
        warnings: imported.deck.importWarnings ?? [],
        summary: publicSummary(imported.deck, imported.summary),
        designReview: auditDeck(imported.deck),
        runbook: runbookOf(imported.deck),
        deck: imported.deck,
      },
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export interface DeckAgentGlobal {
  execute: (action: string, args?: Record<string, unknown>, sessionId?: string) => Promise<DeckAgentResponse>
}

declare global {
  interface Window {
    __maxmaDeckAgent?: DeckAgentGlobal
  }
}

if (typeof window !== 'undefined') {
  window.__maxmaDeckAgent = {
    execute: (action, args = {}, sessionId) => executeDeckAgentAction(action, args, sessionId),
  }
}

function handledByWindow(requestId: string): string | null {
  try {
    const raw = localStorage.getItem(HANDLED_KEY_PREFIX + requestId)
    if (!raw) return null
    const [by, ts] = raw.split(':')
    if (!by) return null
    if (Date.now() - Number(ts ?? 0) > HANDLED_TTL_MS) return null
    return by
  } catch {
    return null
  }
}

function rememberHandled(requestId: string): void {
  try {
    const now = Date.now()
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i) ?? ''
      if (!key.startsWith(HANDLED_KEY_PREFIX)) continue
      const ts = Number((localStorage.getItem(key) ?? '').split(':')[1] ?? 0)
      if (now - ts > HANDLED_TTL_MS) localStorage.removeItem(key)
    }
    localStorage.setItem(HANDLED_KEY_PREFIX + requestId, `${windowId()}:${now}`)
  } catch {
    /* 隐私模式：退化成每窗口各执行一次 */
  }
}

function handledHere(requestId: string): boolean {
  return handledByWindow(requestId) === windowId()
}

async function runInOneWindow<T>(requestId: string, task: () => Promise<T>): Promise<T | null> {
  const locks = navigator.locks
  if (!locks?.request) {
    if (handledByWindow(requestId)) return null
    rememberHandled(requestId)
    return task()
  }
  return new Promise<T | null>((resolve, reject) => {
    void locks.request(`maxma-deck-command:${requestId}`, async () => {
      if (handledByWindow(requestId)) {
        resolve(null)
        return
      }
      rememberHandled(requestId)
      try {
        resolve(await task())
      } catch (error) {
        reject(error)
      }
    })
  })
}

export interface DeckAgentRequestPayload {
  request_id?: unknown
  action?: unknown
  args?: unknown
}

export interface DeckAgentCommandResult {
  request_id: string
  result?: unknown
  error?: string
}

/** 其它窗口执行完 deck_apply 后，后端广播应用后的整份文档；这里无历史地跟随。 */
export function applyRemoteDeckPatch(sessionId: string, payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const record = payload as { request_id?: unknown; deck?: unknown; base_updated_at?: unknown }
  const requestId = typeof record.request_id === 'string' ? record.request_id : ''
  if (requestId && handledHere(requestId)) return false
  if (!record.deck || typeof record.deck !== 'object') return false
  const candidate = normalizeDeckDoc(record.deck)
  const controller = controllers.get(normalizeDeckSessionKey(sessionId))
  if (!controller) return false
  const baseUpdatedAt = typeof record.base_updated_at === 'number' && Number.isFinite(record.base_updated_at)
    ? record.base_updated_at
    : null
  return controller.commitRemote(candidate, baseUpdatedAt)
}

export async function handleDeckAgentCommand(
  sessionId: string,
  payload: DeckAgentRequestPayload,
  respond: (result: DeckAgentCommandResult) => void,
  sendPatch?: (patch: { request_id: string; deck: DeckDoc; base_updated_at?: number }) => void,
): Promise<void> {
  const requestId = typeof payload.request_id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(payload.request_id)
    ? payload.request_id
    : ''
  if (!requestId) return
  const action = typeof payload.action === 'string' ? payload.action : ''
  try {
    const result = await runInOneWindow(requestId, () =>
      executeDeckAgentAction(action, payload.args, sessionId))
    if (result === null) return
    if (!result.ok) {
      respond({ request_id: requestId, error: result.error })
      return
    }
    const raw = result.result as Record<string, unknown> | null
    if (action === 'export') {
      respond({ request_id: requestId, result: raw ?? {} })
      return
    }
    const deck = raw?.deck
    const publicResult: Record<string, unknown> = { ...(raw ?? {}) }
    delete publicResult.deck
    delete publicResult.baseUpdatedAt
    respond({ request_id: requestId, result: publicResult })
    if (action === 'apply' && sendPatch && deck && typeof deck === 'object') {
      sendPatch({
        request_id: requestId,
        deck: deck as DeckDoc,
        ...(typeof raw?.baseUpdatedAt === 'number' && Number.isFinite(raw.baseUpdatedAt)
          ? { base_updated_at: raw.baseUpdatedAt }
          : {}),
      })
    }
  } catch (error) {
    respond({
      request_id: requestId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** 测试/UI 驱动可直接调用，绕过 WS。 */
export async function executeDeckActionForTest(
  action: string,
  args: Record<string, unknown> = {},
  sessionId?: string,
): Promise<DeckAgentResponse> {
  return executeDeckAgentAction(action, args, sessionId)
}
