import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { api } from '../src/api'
import { createDefaultProject } from '../src/components/workbench/design/canvasModel'
import {
  commitCanvasProject,
  deleteSessionCanvasCache,
  getCanvasSyncStatus,
  retryPendingCanvasWrites,
  saveDesignProject,
  subscribeCanvasSyncStatus,
} from '../src/components/workbench/design/designCanvasStorage'
import type { DesignProject } from '../src/types/designCanvas'

const originalGet = api.getDocument
const originalPut = api.putDocument
const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const keys: string[] = []

function memStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => { map.delete(k) },
    setItem: (k: string, v: string) => { map.set(k, String(v)) },
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: memStorage() })
})

afterEach(async () => {
  api.getDocument = originalGet
  api.putDocument = originalPut
  for (const key of keys.splice(0)) await deleteSessionCanvasCache(key)
  if (originalLocalStorage) Object.defineProperty(globalThis, 'localStorage', originalLocalStorage)
  else delete (globalThis as { localStorage?: unknown }).localStorage
})

describe('R15 画布同步状态与断网恢复', () => {
  test('saveDesignProject 成功写入统一文档并收敛到 idle，同值不重复通知', async () => {
    const key = 'canvas-r15-ok'
    keys.push(key)
    let remoteRev = 1
    api.getDocument = (async () => {
      throw Object.assign(new Error('missing'), { status: 404, body: { error: { code: 'DOCUMENT_NOT_FOUND' } } })
    }) as typeof api.getDocument
    api.putDocument = (async (_kind: string, sessionId: string, payload: Record<string, unknown>) => ({
      document: { id: sessionId, sessionId, kind: 'canvas', revision: ++remoteRev, updatedAt: Date.now(), payload },
    })) as typeof api.putDocument

    const states: string[] = []
    const unsub = subscribeCanvasSyncStatus(() => states.push(getCanvasSyncStatus(key)))
    try {
      const draft: DesignProject = { ...createDefaultProject(), name: 'R15 同步海报' }
      await saveDesignProject(key, draft)
      expect(getCanvasSyncStatus(key)).toBe('idle')
      expect(states).toEqual(['pending', 'idle']) // pending 与 idle 各通知一次，无重复抖动
    } finally {
      unsub()
    }
    expect(getCanvasSyncStatus(key)).toBe('idle')
  })

  test('离线失败的画布草稿进入待同步并在恢复后重发成功', async () => {
    const key = 'canvas-r15-offline'
    keys.push(key)
    let online = false
    let puts = 0
    api.getDocument = (async () => ({
      document: { id: key, sessionId: key, kind: 'canvas', revision: 1, updatedAt: 100, payload: {} },
    })) as typeof api.getDocument
    // 首次加载建立 canonical 基线，避免未知基线拒绝覆盖保护
    api.putDocument = (async (_kind: string, _sessionId: string, payload: Record<string, unknown>) => {
      puts++
      if (!online) throw new Error('network connection failed')
      return { document: { id: key, sessionId: key, kind: 'canvas', revision: 2, updatedAt: Date.now(), payload } }
    }) as typeof api.putDocument

    const base = createDefaultProject()
    // 先播种一次已知 revision 的 canonical 状态（模拟已加载远端）
    api.getDocument = (async () => {
      throw Object.assign(new Error('missing'), { status: 404, body: { error: { code: 'DOCUMENT_NOT_FOUND' } } })
    }) as typeof api.getDocument
    online = true
    await saveDesignProject(key, base)
    expect(getCanvasSyncStatus(key)).toBe('idle')

    // 断网后本地新草稿写远端失败 → offline，并进入待同步队列
    online = false
    const offlineDraft: DesignProject = { ...createDefaultProject(), name: '断网草稿' }
    await saveDesignProject(key, offlineDraft)
    expect(getCanvasSyncStatus(key)).toBe('offline')

    // 恢复在线 → retryPendingCanvasWrites 自动重发并收敛为 idle
    online = true
    const beforeRetry = puts
    const recovered = await retryPendingCanvasWrites(key)
    expect(recovered).toBe(true)
    expect(puts).toBeGreaterThan(beforeRetry)
    expect(getCanvasSyncStatus(key)).toBe('idle')
    expect(await retryPendingCanvasWrites(key)).toBe(false) // 队列已清空
  })

  test('commitCanvasProject 冲突与成功分别映射 conflict / idle', async () => {
    const key = 'canvas-r15-commit'
    keys.push(key)
    let conflict = false
    api.getDocument = (async () => ({
      document: { id: key, sessionId: key, kind: 'canvas', revision: 3, updatedAt: 555, payload: {} },
    })) as typeof api.getDocument
    api.putDocument = (async (_kind: string, _sessionId: string, payload: Record<string, unknown>) => {
      if (conflict) {
        throw Object.assign(new Error('conflict'), { status: 409, currentRevision: 4, body: { error: { code: 'DOCUMENT_CONFLICT' } } })
      }
      return { document: { id: key, sessionId: key, kind: 'canvas', revision: 4, updatedAt: 600, payload } }
    }) as typeof api.putDocument

    await commitCanvasProject(key, createDefaultProject(), 555)
    expect(getCanvasSyncStatus(key)).toBe('idle')

    conflict = true
    await expect(commitCanvasProject(key, createDefaultProject(), 555)).rejects.toThrow('conflict')
    expect(getCanvasSyncStatus(key)).toBe('conflict')
  })
})
