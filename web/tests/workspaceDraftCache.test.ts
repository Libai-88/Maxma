import { describe, expect, test } from 'bun:test'

import {
  clearWorkspaceSnapshot,
  loadWorkspaceSnapshot,
  parseWorkspaceSnapshot,
  saveWorkspaceSnapshot,
  serializeWorkspaceSnapshot,
  type WorkspaceFileSnapshot,
} from '../src/components/workbench/workspaceDraftCache.ts'

function sampleSnapshot(): WorkspaceFileSnapshot {
  return {
    tabs: [
      { path: 'README.md', name: 'README.md', size: 12, mtime: 1000, type: 'file' },
      { path: 'src/main.ts', name: 'main.ts', size: 48, mtime: 2000, type: 'file' },
    ],
    activePath: 'src/main.ts',
    editingPath: 'src/main.ts',
    drafts: {
      'src/main.ts': {
        content: 'edited',
        original: 'original',
        baseHash: 'hash-1',
        dirty: true,
        saving: false,
        error: '',
        conflict: false,
      },
    },
  }
}

describe('workspaceDraftCache', () => {
  test('序列化后可完整还原 tab、活动项与未保存草稿', () => {
    const snapshot = sampleSnapshot()
    const parsed = parseWorkspaceSnapshot(serializeWorkspaceSnapshot(snapshot))
    expect(parsed).toEqual(snapshot)
  })

  test('恢复时丢弃失效条目、重置 saving，并修正越界的活动路径', () => {
    const raw = JSON.stringify({
      version: 1,
      tabs: [
        { path: 'a.txt', name: 'a.txt', size: 1, mtime: 2, type: 'file' },
        { path: 'a.txt', name: 'dup', size: 1, mtime: 2, type: 'file' },
        { path: 'bad', name: 'bad', size: 'x', mtime: 2, type: 'file' },
      ],
      activePath: 'missing.txt',
      editingPath: 'missing.txt',
      drafts: {
        'a.txt': {
          content: 'new',
          original: 'old',
          baseHash: 'h',
          dirty: true,
          saving: true,
          error: '',
          conflict: false,
        },
        'ghost.txt': {
          content: 'lost',
          original: 'old',
          baseHash: 'h',
          dirty: true,
          saving: false,
          error: '',
          conflict: false,
        },
      },
    })
    const parsed = parseWorkspaceSnapshot(raw)
    expect(parsed).not.toBeNull()
    expect(parsed?.tabs).toHaveLength(1)
    expect(parsed?.activePath).toBe('a.txt')
    expect(parsed?.editingPath).toBe('')
    expect(parsed?.drafts['a.txt']?.saving).toBe(false)
    expect(parsed?.drafts['a.txt']?.dirty).toBe(true)
    expect(parsed?.drafts['ghost.txt']).toBeUndefined()
  })

  test('版本不符或 JSON 损坏时拒绝恢复', () => {
    expect(parseWorkspaceSnapshot('not json')).toBeNull()
    expect(parseWorkspaceSnapshot(JSON.stringify({ version: 2, tabs: [] }))).toBeNull()
    expect(parseWorkspaceSnapshot(JSON.stringify({ version: 1, tabs: 'oops' }))).toBeNull()
  })

  test('内存缓存按根隔离，读取返回副本，空快照与显式清理都会移除缓存', () => {
    const rootA = `root-${Date.now()}-a`
    const rootB = `root-${Date.now()}-b`
    saveWorkspaceSnapshot(rootA, sampleSnapshot())
    const loaded = loadWorkspaceSnapshot(rootA)
    expect(loaded).toEqual(sampleSnapshot())
    expect(loadWorkspaceSnapshot(rootB)).toBeNull()

    if (loaded) loaded.activePath = 'mutated'
    expect(loadWorkspaceSnapshot(rootA)?.activePath).toBe('src/main.ts')

    saveWorkspaceSnapshot(rootA, { tabs: [], activePath: '', editingPath: '', drafts: {} })
    expect(loadWorkspaceSnapshot(rootA)).toBeNull()

    saveWorkspaceSnapshot(rootA, sampleSnapshot())
    clearWorkspaceSnapshot(rootA)
    expect(loadWorkspaceSnapshot(rootA)).toBeNull()
  })
})
