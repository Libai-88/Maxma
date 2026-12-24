/**
 * web/tests/canvasRemotePatch.test.ts — 画布内容跨窗口同步。
 *
 * 真机（2026-12-10，两个窗口同一会话）：窗口 A 执行 canvas_apply 后，窗口 B 的画布
 * 一直停在旧画面（画布状态是各窗口自己的 React/Konva 实例，改动没有任何广播）。
 * 现在执行窗口的回执里本来就有整张项目，后端据此广播 canvas_project_patch，
 * 非执行窗口只应用、不回执、不入历史。
 */

import { describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { api } from '../src/api'
import { useSessionStore } from '../src/stores/session'
import { createDefaultProject } from '../src/components/workbench/design/canvasModel'
import {
  applyRemoteCanvasPatch,
  handleCanvasAgentCommand,
  registerDesignCanvasAgent,
  type CanvasAgentCommandResult,
} from '../src/components/workbench/design/designCanvasAgentBridge'
import { deleteSessionCanvasCache, getCanvasRevision, loadDesignProject, saveDesignProject, subscribeCanvasDeletion } from '../src/components/workbench/design/designCanvasStorage'
import type { DesignProject } from '../src/types/designCanvas'

const bridge = readFileSync(new URL('../src/components/workbench/design/designCanvasAgentBridge.ts', import.meta.url), 'utf8')
const storage = readFileSync(new URL('../src/components/workbench/design/designCanvasStorage.ts', import.meta.url), 'utf8')
const conn = readFileSync(new URL('../src/hooks/chat/sessionConnection.ts', import.meta.url), 'utf8')
const backend = readFileSync(new URL('../../bun-backend/src/routes/chat/client-messages.ts', import.meta.url), 'utf8')
const pane = readFileSync(new URL('../src/components/workbench/design/DesignCanvasPane.tsx', import.meta.url), 'utf8')

describe('canvas_project_patch', () => {
  test('前端按 raw type 接收并应用（不进聊天事件流）', () => {
    expect(conn).toContain("rawType === 'canvas_project_patch'")
    expect(conn).toContain('applyRemoteCanvasPatch(sid, payload)')

  })

  test('执行窗口自己不再套一遍（按 request_id 判定）', () => {
    expect(bridge).toContain('if (requestId && handledHere(requestId))')
  })

  test('远端改动不入撤销历史（否则两个窗口的撤销栈会错位）', () => {
    expect(bridge).toContain('{ history: false, preserveTimestamp: true }')
  })

  test('形状校验：artboard + elements 数组才认', () => {
    expect(bridge).toContain('if (!candidate.artboard || !Array.isArray(candidate.elements))')
  })

  test('后端只广播被接受的回执，且带 512KB 上限', () => {
    expect(backend).toContain('validCanvasProject')
    expect(backend).toContain('512 * 1024')
    expect(backend).toContain('type: "canvas_project_patch"')
  })

  test('控制器透传 commit 选项，远端补丁带基线版本避免覆盖本地并发编辑', () => {
    expect(pane).toContain('canvasRef.current.commitProject(recipe, options)')
    expect(bridge).toContain('baseUpdatedAt')
    expect(bridge).toContain('base_updated_at')
    expect(bridge).toContain('local project diverged')
    expect(backend).toContain('base_updated_at')
  })

  test('R10 WS patch 只在文档功能明确关闭时作为 fallback', () => {
    expect(storage).toContain("return errorCode(error) === 'DOC_STORE_DISABLED'")
    expect(bridge).toContain('if (featureDisabled && applied.changed)')
  })
})

async function applyWithPendingPut(
  name: string,
  check: (state: {
    base: DesignProject
    candidate: DesignProject
    current: () => DesignProject
    localEdit: (project: DesignProject) => void
    sessionId: string
    replies: CanvasAgentCommandResult[]
    patches: unknown[]
    resolve: () => void
    reject: (error: Error) => void
    done: Promise<void>
    cache: Map<string, string>
    writes: () => number
    selections: () => number
  }) => Promise<void>,
) {
  const sessionId = `canvas-cas-${name}`
  const base = createDefaultProject()
  let project = base
  let selections = 0
  const cache = new Map<string, string>()
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    get length() { return cache.size },
    key: (index: number) => [...cache.keys()][index],
    getItem: (key: string) => cache.get(key) ?? null,
    setItem: (key: string, value: string) => cache.set(key, value),
    removeItem: (key: string) => cache.delete(key),
  } })
  const previousSession = useSessionStore.getState().sessionId
  useSessionStore.setState({ sessionId })
  const unregister = registerDesignCanvasAgent(sessionId, {
    getProject: () => project,
    getSelectedId: () => null,
    getSelectedIds: () => [],
    commitProject: (recipe) => {
      const next = recipe(project)
      if (next) project = next
      return next
    },
    select: () => { selections++ },
    selectMany: () => { selections++ },
    exportPng: async () => '',
  })
  const document = (payload: Record<string, unknown>, revision: number) => ({
    id: sessionId, sessionId, kind: 'canvas' as const, revision, updatedAt: payload.updatedAt as number, payload,
  })
  const get = spyOn(api, 'getDocument').mockResolvedValue({ document: document({ ...base }, 3) })
  const request = Promise.withResolvers<{ project: DesignProject; baseRevision: number | null | undefined }>()
  const response = Promise.withResolvers<{ document: ReturnType<typeof document> }>()
  const put = spyOn(api, 'putDocument').mockImplementation((_, __, payload, baseRevision) => {
    request.resolve({ project: payload as unknown as DesignProject, baseRevision })
    return response.promise
  })
  const replies: CanvasAgentCommandResult[] = []
  const patches: unknown[] = []
  const done = handleCanvasAgentCommand(sessionId, {
    request_id: sessionId, action: 'apply', args: { operations: [
      { op: 'set_mode', mode: 'fast' }, { op: 'add_research', finding: 'A researched finding' },
      { op: 'add_text', text: 'A Canvas element' },
    ] },
  }, (reply) => replies.push(reply), (patch) => patches.push(patch))
  try {
    const submitted = await Promise.race([request.promise, done.then(() => { throw new Error(JSON.stringify(replies)) })])
    expect(submitted.baseRevision).toBe(3)
    expect(submitted.project.elements).toHaveLength(1)
    expect(submitted.project.runbook?.research).toHaveLength(1)
    expect(project).toBe(base)
    expect(selections).toBe(0)
    expect(replies).toEqual([])
    expect(cache.has(`maxmahere.design-canvas.v1:${sessionId}`)).toBe(false)
    await check({
      base, candidate: submitted.project, current: () => project,
      localEdit: (next) => { project = next }, sessionId, replies, patches, done, cache,
      resolve: () => response.resolve({ document: document({ ...submitted.project }, 4) }),
      reject: response.reject, writes: () => put.mock.calls.length, selections: () => selections,
    })
  } finally {
    response.resolve({ document: document({ ...project }, 4) })
    await done
    put.mockRestore()
    get.mockRestore()
    unregister()
    useSessionStore.setState({ sessionId: previousSession })
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
}

for (const [name, error] of [
  ['conflict', Object.assign(new Error('revision conflict'), { status: 409 })],
  ['network', new TypeError('network unavailable')],
] as const) {
  test(`mixed Canvas apply leaves UI, selection and cache unchanged on ${name} failure`, async () => {
    await applyWithPendingPut(name, async ({ base, current, reject, done, replies, patches, sessionId, cache, writes, selections }) => {
      reject(error)
      await done
      expect(replies).toEqual([{ request_id: sessionId, error: error.message }])
      expect(patches).toEqual([])
      expect(current()).toBe(base)
      expect(selections()).toBe(0)
      expect(cache.has(`maxmahere.design-canvas.v1:${sessionId}`)).toBe(false)
      expect(writes()).toBe(1)
    })
  })
}

test('explicitly disabled document storage adopts locally and emits only the legacy patch', async () => {
  await applyWithPendingPut('disabled', async ({ base, current, candidate, reject, done, replies, patches, sessionId, writes }) => {
    reject(Object.assign(new Error('disabled'), { status: 503, body: { error: { code: 'DOC_STORE_DISABLED' } } }))
    await done
    expect(current()).toBe(candidate)
    expect(replies[0]?.result).toMatchObject({ project: candidate })
    expect(replies[0]?.result).not.toHaveProperty('revision')
    expect(patches).toEqual([{ request_id: sessionId, project: candidate, base_updated_at: base.updatedAt }])
    await saveDesignProject(sessionId, current())
    expect(writes()).toBe(1)
  })
})

test('the initiating window ignores its pending echo, then adopts the exact saved payload and acks its revision', async () => {
  await applyWithPendingPut('success', async ({ base, current, candidate, resolve, done, replies, sessionId, writes }) => {
    expect(applyRemoteCanvasPatch(sessionId, {
      request_id: '', project: { ...candidate }, revision: 4, base_updated_at: base.updatedAt,
    })).toBe(false)
    expect(current()).toBe(base)
    resolve()
    await done
    expect(current()).toBe(candidate)
    expect(replies[0]?.result).toMatchObject({ project: candidate, revision: 4 })
    expect(applyRemoteCanvasPatch(sessionId, {
      request_id: '', project: { ...candidate, name: 'Remote', updatedAt: candidate.updatedAt + 1 },
      revision: 5, base_updated_at: candidate.updatedAt,
    })).toBe(true)
    await saveDesignProject(sessionId, current())
    expect(current().name).toBe('Remote')
    expect(writes()).toBe(1)
  })
})

test('successful CAS response does not replace a newer remote revision', async () => {
  await applyWithPendingPut('remote-winner', async ({ base, current, resolve, done, replies, sessionId }) => {
    const newer = { ...base, name: 'Newer canonical', updatedAt: base.updatedAt + 100 }
    expect(applyRemoteCanvasPatch(sessionId, {
      request_id: '', project: newer, revision: 5, base_updated_at: base.updatedAt,
    })).toBe(true)
    resolve()
    await done
    expect(current()).toBe(newer)
    expect(replies[0]?.result).toMatchObject({ revision: 4 })
  })
})

test('successful CAS does not replace a local edit made during the PUT', async () => {
  await applyWithPendingPut('dirty', async ({ base, current, localEdit, resolve, done, replies, sessionId, writes, selections }) => {
    const edit = { ...base, name: 'Local edit', updatedAt: base.updatedAt + 100 }
    localEdit(edit)
    resolve()
    await done
    expect(current()).toBe(edit)
    expect(selections()).toBe(0)
    expect(replies[0]?.result).toMatchObject({ revision: 4 })
    await saveDesignProject(sessionId, edit)
    expect(writes()).toBe(1)
  })
})

test('session deletion clears only its Canvas cache and drops pending work and late patches', async () => {
  await applyWithPendingPut('deleted', async ({ sessionId, base, current, candidate, cache, resolve, done, writes, replies }) => {
    const cacheKey = `maxmahere.design-canvas.v1:${sessionId}`
    const otherKey = 'maxmahere.design-canvas.v1:another-session'
    cache.set(cacheKey, JSON.stringify(base))
    cache.set(otherKey, JSON.stringify(base))
    const notified: string[] = []
    const unsubscribe = subscribeCanvasDeletion((key) => notified.push(key))
    try {
      await deleteSessionCanvasCache(sessionId)
      resolve()
      await done
      expect(notified).toEqual([sessionId])
      expect(cache.has(cacheKey)).toBe(false)
      expect(cache.has(otherKey)).toBe(true)
      expect(current()).toBe(base)
      expect(replies[0]?.error).toBeDefined()
      expect(applyRemoteCanvasPatch(sessionId, { request_id: '', project: candidate, revision: 4 })).toBe(false)
      expect(await saveDesignProject(sessionId, base)).toBe(false)
      expect(await loadDesignProject(sessionId)).toBeNull()
      expect(getCanvasRevision(sessionId)).toBe(-1)
      expect(cache.has(cacheKey)).toBe(false)
      expect(writes()).toBe(1)
    } finally {
      unsubscribe()
    }
  })
})

test('autosave conflict keeps the draft local and reload never rebases it onto the winner', async () => {
  const key = 'canvas-autosave-reload-conflict'
  const base = createDefaultProject()
  const draft = { ...base, name: 'Unmerged draft', updatedAt: base.updatedAt + 100 }
  const winner = { ...base, name: 'Canonical winner', updatedAt: base.updatedAt + 1 }
  const cache = new Map<string, string>()
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => cache.get(key) ?? null,
    setItem: (key: string, value: string) => cache.set(key, value),
  } })
  const response = (project: DesignProject, revision: number) => ({
    document: { id: key, sessionId: key, kind: 'canvas' as const, revision, updatedAt: project.updatedAt, payload: { ...project } },
  })
  const get = spyOn(api, 'getDocument').mockResolvedValueOnce(response(base, 3)).mockResolvedValue(response(winner, 4))
  const put = spyOn(api, 'putDocument').mockRejectedValue(Object.assign(new Error('conflict'), {
    status: 409, currentRevision: 4, body: { error: { code: 'DOCUMENT_CONFLICT' } },
  }))
  try {
    expect((await loadDesignProject(key))?.name).toBe(base.name)
    await saveDesignProject(key, draft)
    expect(put.mock.calls[0]?.[3]).toBe(3)
    expect(JSON.parse(cache.get(`maxmahere.design-canvas.v1:${key}`)!).name).toBe(draft.name)
    await saveDesignProject(key, draft)
    expect(put.mock.calls).toHaveLength(1)
    const reopened = await loadDesignProject(key)
    expect(reopened?.name).toBe(winner.name)
    await saveDesignProject(key, reopened!)
    expect(put.mock.calls).toHaveLength(1)
    expect(JSON.parse(cache.get(`maxmahere.design-canvas.v1:${key}`)!).name).toBe(draft.name)
    // An explicit edit uses the reopened project's revision, not its clock.
    const a4 = { ...winner, name: 'A4 after redo', updatedAt: 1, artboard: { ...winner.artboard, width: 2480, height: 3508 } }
    put.mockImplementationOnce(async () => {
      get.mockResolvedValue(response(a4, 5))
      return response(a4, 5)
    })
    const flush = saveDesignProject(key, a4)
    const restored = await loadDesignProject(key)
    await flush
    expect(put.mock.calls[1]?.[3]).toBe(4)
    expect(restored).toMatchObject({ name: a4.name, artboard: { width: 2480, height: 3508 } })
  } finally {
    get.mockRestore()
    put.mockRestore()
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})
