/**
 * 设计画布的 Agent 通道：sidecar 发 canvas_command → 本模块在真实画布组件上执行
 * → 通过同一会话 WS 回 canvas_agent_result。
 *
 * 关键约束：
 * - 只允许当前会话；并行会话不能让工具误改另一张画布。
 * - 画布未打开时自动打开「设计」页，等 React/Konva 挂载后再执行。
 * - 多窗口下同一条命令只能执行一次：Web Locks 负责串行化，同源 localStorage 里的
 *   "已处理 request_id" 标记负责去重（只靠锁挡不住先后到达的两次投递）。
 */
import { windowId } from '@/lib/windowId'
import { useSessionStore } from '@/stores/session'
import { useWorkbenchStore } from '@/stores/workbench'
import type { DesignProject } from '@/types/designCanvas'
import {
  applyDesignOperations,
  normalizeAgentOperations,
  summarizeDesignProject,
  type CanvasAgentApplyResult,
} from './canvasAgentOperations'
import { createDesignAssetFromDataUrl } from './useDesignImages'
import {
  RUNBOOK_OPERATIONS,
  applyRunbookOperation,
  buildBlockers,
  runbookSummary,
} from '@/lib/runbook'

const CONTROLLER_WAIT_MS = 6_000
const POLL_INTERVAL_MS = 50

export interface CanvasAgentController {
  getProject: () => DesignProject | null
  getSelectedId: () => string | null
  /** 多选时的完整选区；单选/空选时长度 0 或 1。 */
  getSelectedIds: () => string[]
  commitProject: (
    recipe: (current: DesignProject) => DesignProject | null,
    options?: { history?: boolean },
  ) => DesignProject | null
  select: (id: string | null) => void
  selectMany: (ids: readonly string[]) => void
  exportPng: () => Promise<string>
}

export interface CanvasAgentRequestPayload {
  request_id?: unknown
  action?: unknown
  args?: unknown
}

export interface CanvasAgentCommandResult {
  request_id: string
  result?: unknown
  error?: string
}

type CanvasAgentResponse =
  | { ok: true; result: unknown }
  | { ok: false; error: string }

const controllers = new Map<string, CanvasAgentController>()

function currentSessionKey(): string {
  return useSessionStore.getState().sessionId || 'global'
}

/** 会话键：空串 / 非法值统一落到 `global`，注册与查找必须用同一套规则。 */
export function normalizeSessionKey(sessionId: unknown): string {
  return typeof sessionId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(sessionId)
    ? sessionId
    : 'global'
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

export function registerDesignCanvasAgent(
  sessionKey: string,
  controller: CanvasAgentController,
): () => void {
  controllers.set(sessionKey, controller)
  return () => {
    if (controllers.get(sessionKey) === controller) controllers.delete(sessionKey)
  }
}

function sanitizeExportName(name: string): string {
  return name.replace(/[\\/:*?"<>|\s]+/g, '').trim().slice(0, 60) || '设计画布'
}

async function ensureCanvasReady(sessionKey: string): Promise<CanvasAgentController> {
  const active = currentSessionKey()
  if (sessionKey !== active) {
    throw new Error(`画布只允许操作当前会话（当前 ${active.slice(0, 8)}，请求 ${sessionKey.slice(0, 8)}）`)
  }

  const existing = controllers.get(sessionKey)
  if (existing) return existing

  const workbench = useWorkbenchStore.getState()
  if (!workbench.isOpen) workbench.open()
  workbench.setTab('canvas', sessionKey === 'global' ? undefined : sessionKey)

  const deadline = Date.now() + CONTROLLER_WAIT_MS
  while (Date.now() < deadline) {
    const controller = controllers.get(sessionKey)
    if (controller) return controller
    await sleep(POLL_INTERVAL_MS)
  }
  throw new Error('画布面板未能在 6 秒内就绪；请确认右侧工作台可用后重试')
}

async function executeRead(controller: CanvasAgentController): Promise<unknown> {
  const project = controller.getProject()
  if (!project) throw new Error('画布项目尚未加载')
  return {
    ...summarizeDesignProject(project, controller.getSelectedId()),
    runbook: runbookSummary(project.runbook, project.updatedAt),
  }
}

async function executeApply(
  controller: CanvasAgentController,
  rawArgs: Record<string, unknown>,
): Promise<CanvasAgentApplyResult & {
  summary: ReturnType<typeof summarizeDesignProject>
  baseUpdatedAt: number
  runbook: ReturnType<typeof runbookSummary>
}> {
  if (!controller.getProject()) throw new Error('画布项目尚未加载')
  const rawOperations = Array.isArray(rawArgs.operations) ? rawArgs.operations : []
  const runbookOps = rawOperations.filter((item) => (
    item && typeof item === 'object' && !Array.isArray(item)
    && RUNBOOK_OPERATIONS.has(String((item as { op?: unknown }).op ?? ''))
  ))
  const contentOps = rawOperations.filter((item) => !runbookOps.includes(item))
  const before = controller.getProject()!
  let runbookProject: DesignProject | null = null
  if (runbookOps.length > 0) {
    let nextRunbook = before.runbook
    for (const operation of runbookOps) {
      nextRunbook = applyRunbookOperation(nextRunbook, operation as Record<string, unknown>)
    }
    const committed = controller.commitProject((current) => ({
      ...current,
      runbook: nextRunbook!,
      updatedAt: Date.now(),
    }), { history: false })
    runbookProject = committed
    if (committed) {
      const blockers = buildBlockers(committed.runbook)
      if (contentOps.length > 0 && blockers.length > 0) {
        throw new Error(blockers.map((item) => item.message).join('；'))
      }
    }
  } else {
    const blockers = buildBlockers(before.runbook)
    const CONTENT = new Set(['add_text', 'add_shape', 'add_image', 'update', 'remove', 'duplicate', 'clear'])
    if (contentOps.some((item) => CONTENT.has(String((item as { op?: unknown } | null)?.op ?? ''))) && blockers.length > 0) {
      throw new Error(blockers.map((item) => item.message).join('；'))
    }
  }
  if (contentOps.length === 0) {
    const project = runbookProject ?? controller.getProject()!
    return {
      project,
      changed: runbookOps.length > 0,
      selectedId: controller.getSelectedId(),
      selectedIds: controller.getSelectedIds(),
      addedIds: [],
      changedIds: [],
      removedIds: [],
      messages: runbookOps.length > 0 ? ['工作流已更新'] : [],
      history: false,
      summary: summarizeDesignProject(project, controller.getSelectedId(), controller.getSelectedIds()),
      baseUpdatedAt: before.updatedAt,
      runbook: runbookSummary(project.runbook, project.updatedAt),
    }
  }
  const operations = normalizeAgentOperations(contentOps)
  const first = operations[0]
  if (operations.length === 1 && first && (first.op === 'undo' || first.op === 'redo')) {
    throw new Error(`${first.op} 需要单独调用；本轮 canvas_apply 只接受编辑操作`)
  }

  for (const operation of operations) {
    if (operation.op !== 'add_image') continue
    const source = (operation as { dataUrl?: unknown }).dataUrl
    const name = (operation as { fileName?: unknown }).fileName
    if (typeof source !== 'string' || !source.startsWith('data:image/')) {
      throw new Error('add_image 缺少图片数据；请传绝对路径 imagePath')
    }
    if (typeof name !== 'string' || !name.trim()) {
      throw new Error('add_image 缺少文件名')
    }
    const mime = source.slice(5, source.indexOf(';'))
    const asset = await createDesignAssetFromDataUrl(source, name.trim().slice(0, 120), mime)
    if (!asset) throw new Error('图片解码或落库失败（最大 20 MB，最长边会缩到 2400）')
    operation.asset = asset
  }

  // 图片落库期间本地可能继续编辑：所有 await 结束后再取最新快照与选区。
  const latest = controller.getProject()
  if (!latest) throw new Error('画布项目尚未加载')
  const projectForApply = runbookProject ? { ...latest, runbook: runbookProject.runbook } : latest
  const selectedBefore = controller.getSelectedId()
  const selectedIdsBefore = controller.getSelectedIds()
  const result = applyDesignOperations(projectForApply, operations, selectedBefore, selectedIdsBefore)
  // 用 commitProject 的返回值作为回执，不要回读 controller.getProject()：
  // 那条路径读的是 React state，commit 后要到下一次渲染才更新，同步回读会拿到
  // 写入前的旧项目（表现为 addedIds 有值但 summary.elements 为空）。
  let nextProject = latest
  if (result.changed) {
    const committed = controller.commitProject(() => result.project)
    if (!committed) throw new Error('画布写入没有产生新项目')
    nextProject = committed
  }
  if (result.selectedIds.length > 1) controller.selectMany(result.selectedIds)
  else controller.select(result.selectedId)
  return {
    ...result,
    project: nextProject,
    baseUpdatedAt: latest.updatedAt,
    summary: summarizeDesignProject(nextProject, result.selectedId, result.selectedIds),
    runbook: runbookSummary(nextProject.runbook, nextProject.updatedAt),
  }
}

async function executeExport(
  controller: CanvasAgentController,
  rawArgs: Record<string, unknown>,
): Promise<unknown> {
  const project = controller.getProject()
  if (!project) throw new Error('画布项目尚未加载')
  const dataUrl = await controller.exportPng()
  if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error('导出未生成 PNG')
  const name = `${sanitizeExportName(project.name)}.png`
  const toChat = rawArgs.toChat === true
  if (toChat) {
    window.dispatchEvent(new CustomEvent('maxma:add-image-ref', {
      detail: {
        dataUrl,
        label: name,
        sessionId: currentSessionKey() === 'global' ? undefined : currentSessionKey(),
      },
    }))
  }
  return {
    name,
    width: project.artboard.width,
    height: project.artboard.height,
    elementCount: project.elements.length,
    dataUrl,
    queuedForChat: toChat,
  }
}

async function executeCanvasAgentAction(
  action: unknown,
  args: unknown,
  sessionKeyInput?: unknown,
): Promise<CanvasAgentResponse> {
  const sessionKey = normalizeSessionKey(sessionKeyInput ?? currentSessionKey())
  if (typeof action !== 'string' || !['read', 'apply', 'export'].includes(action)) {
    return { ok: false, error: `未知画布动作 ${String(action)}` }
  }
  try {
    const controller = await ensureCanvasReady(sessionKey)
    const rawArgs = args && typeof args === 'object' && !Array.isArray(args)
      ? args as Record<string, unknown>
      : {}
    if (action === 'read') return { ok: true, result: await executeRead(controller) }
    if (action === 'apply') return { ok: true, result: await executeApply(controller, rawArgs) }
    return { ok: true, result: await executeExport(controller, rawArgs) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** 供 UI 驱动/组件内自测直接调用；正式链路走 handleCanvasAgentCommand。 */
export interface CanvasAgentGlobal {
  execute: (action: string, args?: Record<string, unknown>, sessionId?: string) => Promise<CanvasAgentResponse>
}

declare global {
  interface Window {
    __maxmaCanvasAgent?: CanvasAgentGlobal
  }
}

if (typeof window !== 'undefined') {
  window.__maxmaCanvasAgent = {
    execute: (action, args = {}, sessionId) => executeCanvasAgentAction(action, args, sessionId),
  }
}

/**
 * 已处理的 request_id（同源共享）：多窗口"最多执行一次"的判据。
 *
 * ⚠️ 值里必须记住**是哪个窗口**处理的（`<windowId>:<ts>`）。只记"有人处理过"时，
 * 另一个窗口收到同步补丁会以为"我也处理过了"而跳过——画布内容就同步不过去
 * （真机：两窗口都打 skip: handled here，实际只有一个窗口真的执行了）。
 */
const HANDLED_KEY_PREFIX = 'maxma.canvas.handled.'
const HANDLED_TTL_MS = 5 * 60 * 1000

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
    // 顺手清掉过期的，别让 key 无限增长（同源 localStorage 只有几 MB）。
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i) ?? ''
      if (!key.startsWith(HANDLED_KEY_PREFIX)) continue
      const ts = Number((localStorage.getItem(key) ?? '').split(':')[1] ?? 0)
      if (now - ts > HANDLED_TTL_MS) localStorage.removeItem(key)
    }
    localStorage.setItem(HANDLED_KEY_PREFIX + requestId, `${windowId()}:${now}`)
  } catch {
    /* 隐私模式：退化成"每窗口各执行一次"，与旧行为一致 */
  }
}

/** 本窗口是不是这条命令的执行者。 */
function handledHere(requestId: string): boolean {
  return handledByWindow(requestId) === windowId()
}

/**
 * 同一条 canvas_command 广播到会话所有窗口，但**只能执行一次**。
 *
 * ⚠️ 不能用 `{ifAvailable:true}` 抢锁：两窗口收到命令的间隔只要超过一次 apply 的耗时
 * （真机：几十毫秒），锁已经释放，第二个窗口照样拿到 → 同一条 add_text 被执行两次、
 * 画布上出现两个元素。锁只能保证"同时只有一个在跑"，保证不了"这条命令只跑一次"。
 * 正确做法：拿锁 → 查共享的"已处理"标记 → 没处理过才执行并立刻登记 → 释放。
 */
async function runInOneWindow<T>(requestId: string, task: () => Promise<T>): Promise<T | null> {
  const locks = navigator.locks
  if (!locks?.request) {
    if (handledByWindow(requestId)) return null
    rememberHandled(requestId)
    return task()
  }
  return new Promise<T | null>((resolve, reject) => {
    void locks.request(`maxma-canvas-command:${requestId}`, async () => {
      if (handledByWindow(requestId)) {
        resolve(null)
        return
      }
      // 先登记再执行：即使执行中途抛错，也不再让第二个窗口重放同一条命令
      // （画布操作不是幂等的，重放等于画两遍）。
      rememberHandled(requestId)
      try {
        resolve(await task())
      } catch (error) {
        reject(error)
      }
    })
  })
}

/**
 * 别的窗口执行完 canvas_apply 后，后端把「应用后的整张项目」广播回来。
 *
 * 只应用、不回执、不入历史：这不是本窗口发起的编辑，进历史会让本窗口的撤销栈
 * 与真正执行的那个窗口错位。画布面板没开就跳过——它下次打开会从存储里读到最新值。
 */
export function applyRemoteCanvasPatch(sessionId: string, payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const record = payload as { request_id?: unknown; project?: unknown; base_updated_at?: unknown }
  const requestId = typeof record.request_id === 'string' ? record.request_id : ''
  // 本窗口就是执行者：它的画面已经是这份项目，再套一遍是白做功。
  if (requestId && handledHere(requestId)) {
    console.debug('[canvas][patch] skip: handled here', { requestId: requestId.slice(0, 8) })
    return false
  }
  const project = record.project
  if (!project || typeof project !== 'object') {
    console.debug('[canvas][patch] skip: no project')
    return false
  }
  const candidate = project as DesignProject
  if (!candidate.artboard || !Array.isArray(candidate.elements)) {
    console.debug('[canvas][patch] skip: bad shape')
    return false
  }

  const controller = controllers.get(normalizeSessionKey(sessionId))
  if (!controller) {
    // 画布面板没开：跳过即可，下次打开会从存储里读到最新项目。
    console.debug('[canvas][patch] skip: no controller', { sessionId: sessionId.slice(0, 8) })
    return false
  }
  const baseUpdatedAt = typeof record.base_updated_at === "number" && Number.isFinite(record.base_updated_at)
    ? record.base_updated_at
    : null
  const current = controller.getProject()
  if (current) {
    if (baseUpdatedAt !== null) {
      if (current.updatedAt !== baseUpdatedAt) {
        console.debug("[canvas][patch] skip: local project diverged", { requestId: requestId.slice(0, 8) })
        return false
      }
    } else if (candidate.updatedAt <= current.updatedAt) {
      console.debug("[canvas][patch] skip: stale project", { requestId: requestId.slice(0, 8) })
      return false
    }
  }
  const applied = controller.commitProject(() => candidate, { history: false })
  console.debug('[canvas][patch] applied', { requestId: requestId.slice(0, 8), elements: candidate.elements.length, ok: Boolean(applied) })
  return Boolean(applied)
}

/** useChat 收到 canvas_command 时调用；结果由调用方通过原 WS 写回。 */
export async function handleCanvasAgentCommand(
  sessionId: string,
  payload: CanvasAgentRequestPayload,
  respond: (result: CanvasAgentCommandResult) => void,
  /** 把"应用后的整张项目"交给连接层广播；缺省则不广播（单窗口/旧调用方）。 */
  sendPatch?: (patch: { request_id: string; project: DesignProject; base_updated_at?: number }) => void,
): Promise<void> {
  const requestId = typeof payload.request_id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(payload.request_id)
    ? payload.request_id
    : ''
  if (!requestId) return
  const action = typeof payload.action === 'string' ? payload.action : ''
  try {
    const result = await runInOneWindow(requestId, () =>
      executeCanvasAgentAction(action, payload.args, sessionId))
    if (result === null) return
    respond({
      request_id: requestId,
      ...(result.ok ? { result: result.result } : { error: result.error }),
    })
    // apply 成功：执行窗口握有应用后的整张项目（工具回执里被裁掉了），
    // 由它上报，后端转给同会话的其它窗口，避免"这边画完、那边还是旧画面"。
    if (action === 'apply' && result.ok && sendPatch) {
      const applied = result.result as { project?: unknown; baseUpdatedAt?: unknown } | null
      if (applied?.project && typeof applied.project === 'object') {
        sendPatch({
          request_id: requestId,
          project: applied.project as DesignProject,
          ...(typeof applied.baseUpdatedAt === 'number' && Number.isFinite(applied.baseUpdatedAt)
            ? { base_updated_at: applied.baseUpdatedAt }
            : {}),
        })
      }
    }
  } catch (error) {
    respond({
      request_id: requestId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
