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

async function executeDeckAgentAction(
  action: unknown,
  args: unknown,
  sessionKeyInput?: unknown,
): Promise<DeckAgentResponse> {
  const sessionKey = normalizeDeckSessionKey(sessionKeyInput ?? currentSessionKey())
  if (typeof action !== 'string' || !['create', 'read', 'apply', 'export', 'import'].includes(action)) {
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
          deck: created.deck,
        },
      }
    }
    if (action === 'read') {
      const deck = controller.getDeck()
      if (!deck) throw new Error('演示文稿尚未加载')
      return { ok: true, result: summarizeDeck(deck, controller.getSelectedSlideId()) }
    }
    if (action === 'apply') {
      const operations = rawArgs.operations
      const baseRevision = typeof rawArgs.baseRevision === 'number' && Number.isFinite(rawArgs.baseRevision)
        ? rawArgs.baseRevision
        : undefined
      const before = controller.getDeck()
      if (!before) throw new Error('演示文稿尚未加载')
      const baseUpdatedAt = before.updatedAt
      const result = controller.applyOperations(operations, baseRevision)
      if (!result) throw new Error('演示文稿尚未加载')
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
          baseUpdatedAt,
          deck: result.deck,
        },
      }
    }
    if (action === 'export') {
      const snapshot = controller.exportSnapshot()
      return {
        ok: true,
        result: {
          deck: snapshot.deck,
          suggestedName: snapshot.suggestedName,
          slides: snapshot.deck.slides.length,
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
