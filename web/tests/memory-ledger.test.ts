import { describe, expect, test } from 'bun:test'
import {
  describeMemoryConflict,
  groupMemoryLedger,
  resolveMemorySource,
  type MemoryLedgerFact,
} from '@/lib/memoryLedger'

describe('memory provenance ledger', () => {
  const sessions = [
    { session_id: 'session-abc', name: '发布计划' },
    { session_id: 'session-raw' },
  ]
  const projects = [
    { id: 'project-1', title: 'Maxma 前端' },
  ]

  test('resolves session and project labels, and keeps unknown ids raw', () => {
    expect(resolveMemorySource('session-abc', sessions, projects)).toMatchObject({
      kind: 'session',
      label: '发布计划',
    })
    expect(resolveMemorySource('session-raw', sessions, projects)).toMatchObject({
      kind: 'session',
      label: 'session-raw',
    })
    expect(resolveMemorySource('project-1', sessions, projects)).toMatchObject({
      kind: 'project',
      label: 'Maxma 前端',
    })
    expect(resolveMemorySource('external/key', sessions, projects)).toMatchObject({
      kind: 'identifier',
      label: 'external/key',
    })
    expect(resolveMemorySource(undefined, sessions, projects)).toMatchObject({
      kind: 'none',
    })
  })

  test('groups facts into the three layer order without inventing metadata', () => {
    const facts: MemoryLedgerFact[] = [
      { id: 's1', content: '会话结论', category: 'event', updatedAt: '2026-01-03', scope: 'session', source: 'session-abc' },
      { id: 'p1', content: '项目约束', category: 'constraint', updatedAt: '2026-01-02', scope: 'project', source: 'project-1' },
      { id: 'u1', content: '旧条目', category: 'other', updatedAt: '' },
      { id: 'a1', content: '回答先给结论', category: 'preference', updatedAt: '2026-01-01', scope: 'persona' },
    ]

    const sections = groupMemoryLedger(facts, sessions, projects)
    expect(sections.map((section) => section.key)).toEqual(['persona', 'project', 'session', 'unscoped'])
    expect(sections.find((section) => section.key === 'session')?.entries[0]?.sourceInfo.label).toBe('发布计划')
    expect(sections.find((section) => section.key === 'unscoped')?.entries[0]?.updatedAt).toBe('')
  })

  test('describes import and conflict decisions from actual log fields', () => {
    expect(describeMemoryConflict({
      action: 'import',
      mode: 'merge',
      result: { persona: 2, projects: 1, sessions: 3 },
    })).toMatchObject({
      title: '合并导入',
      detail: '人格 2 条 · 项目 1 个 · 会话 3 个',
    })
    expect(describeMemoryConflict({
      action: 'resolve',
      ids: ['m1', 'm2'],
      kept: 'm2',
      reason: '用户后来明确修正',
    })).toMatchObject({
      title: '记忆裁决',
      detail: '保留 m2',
    })
  })
})
