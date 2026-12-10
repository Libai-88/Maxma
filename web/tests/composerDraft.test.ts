/**
 * web/tests/composerDraft.test.ts — 草稿按会话隔离、刷新不丢。
 *
 * 真机复现（2026-12-10）：会话 A 写半句没发，切到新建的会话 B，
 * **草稿跟着过去了**——接着按发送就发进了另一个对话；刷新则整段消失。
 */

import { describe, expect, test } from 'bun:test'

import {
  DRAFT_STORAGE_PREFIX,
  MAX_DRAFT_CHARS,
  clearDraft,
  draftStorageKey,
  legacyDraftStorageKey,
  readDraft,
  writeDraft,
} from '../src/lib/composerDraft'

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => { map.delete(k) },
    setItem: (k: string, v: string) => { map.set(k, v) },
  } as Storage
}

describe('composerDraft', () => {
  test('键名带 sessionId，两个会话互不影响', () => {
    const s = memoryStorage()
    writeDraft('a', '会话 A 的草稿', s, 'w1')
    writeDraft('b', '会话 B 的草稿', s, 'w1')
    expect(readDraft('a', s, 'w1')).toBe('会话 A 的草稿')
    expect(readDraft('b', s, 'w1')).toBe('会话 B 的草稿')
    expect(draftStorageKey('a', 'w1')).toBe(`${DRAFT_STORAGE_PREFIX}w1.a`)
  })

  test('空文本等于删除（不在 localStorage 里留空串）', () => {
    const s = memoryStorage()
    writeDraft('a', 'x', s, 'w1')
    writeDraft('a', '', s, 'w1')
    expect(readDraft('a', s, 'w1')).toBe('')
    expect(s.getItem(draftStorageKey('a', 'w1'))).toBeNull()
  })

  test('超长草稿截断到上限，不撑爆配额', () => {
    const s = memoryStorage()
    writeDraft('a', 'x'.repeat(MAX_DRAFT_CHARS + 500), s, 'w1')
    expect(readDraft('a', s, 'w1').length).toBe(MAX_DRAFT_CHARS)
  })

  test('没有 sessionId 时不写不读（首屏 __pending__ 阶段）', () => {
    const s = memoryStorage()
    writeDraft(undefined, '草稿', s)
    expect(readDraft(undefined, s)).toBe('')
    expect(s.length).toBe(0)
  })

  test('clearDraft 只清指定会话', () => {
    const s = memoryStorage()
    writeDraft('a', '1', s, 'w1')
    writeDraft('b', '2', s, 'w1')
    clearDraft('a', s, 'w1')
    expect(readDraft('a', s)).toBe('')
    expect(readDraft('b', s, 'w1')).toBe('2')
  })

  test('存储抛错（隐私模式/配额满）时读写都不抛', () => {
    const broken = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('quota') },
      removeItem: () => { throw new Error('denied') },
    } as unknown as Storage
    expect(() => writeDraft('a', 'x', broken, 'w1')).not.toThrow()
    expect(readDraft('a', broken, 'w1')).toBe('')
  })
})

describe('跨窗口隔离', () => {
  test('两个窗口写同一会话的草稿互不覆盖', () => {
    const s = memoryStorage()
    writeDraft('sid', '窗口1的草稿', s, 'w1')
    writeDraft('sid', '窗口2的草稿', s, 'w2')
    expect(readDraft('sid', s, 'w1')).toBe('窗口1的草稿')
    expect(readDraft('sid', s, 'w2')).toBe('窗口2的草稿')
  })

  test('同一窗口刷新后仍读得回（窗口 id 在 sessionStorage 里）', () => {
    const s = memoryStorage()
    writeDraft('sid', '我的草稿', s, 'w1')
    expect(readDraft('sid', s, 'w1')).toBe('我的草稿')
  })

  test('升级前存在旧键里的草稿仍能读到（不静默丢）', () => {
    const s = memoryStorage()
    s.setItem(legacyDraftStorageKey('sid'), '旧草稿')
    expect(readDraft('sid', s, 'w9')).toBe('旧草稿')
    // 自己写过之后，读的是自己的键
    writeDraft('sid', '新草稿', s, 'w9')
    expect(readDraft('sid', s, 'w9')).toBe('新草稿')
  })
})
