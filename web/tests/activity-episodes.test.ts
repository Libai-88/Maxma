import { describe, expect, test } from 'bun:test'
import type { ActivityRecord } from '@/types'
import {
  buildActivityEpisodes,
  filterActivityEpisodes,
} from '@/lib/activityEpisodes'

function record(overrides: Partial<ActivityRecord> = {}): ActivityRecord {
  return {
    timestamp: 100,
    category: 'turn',
    event_type: 'turn_start',
    session_id: 'session-1',
    turn_id: 'turn-1',
    tool_name: '',
    level: 'info',
    message: '',
    payload: {},
    ...overrides,
  }
}

describe('activity episodes', () => {
  test('pairs tool start and end by call id and computes duration', () => {
    const view = buildActivityEpisodes([
      record({ timestamp: 100, event_type: 'turn_start', message: '检查项目' }),
      record({
        timestamp: 101,
        category: 'tool',
        event_type: 'tool_start',
        tool_name: 'read',
        message: '调用工具',
        payload: { tool_call_id: 'call-a' },
      }),
      record({
        timestamp: 101.45,
        category: 'tool',
        event_type: 'tool_end',
        tool_name: 'read',
        message: '工具执行完成',
        payload: { tool_call_id: 'call-a' },
      }),
      record({ timestamp: 102, event_type: 'turn_end', message: '完成' }),
    ])

    expect(view.episodes).toHaveLength(1)
    const nodes = view.episodes[0]!.nodes
    expect(nodes).toHaveLength(3)
    const toolNode = nodes.find((node) => node.category === 'tool')!
    expect(toolNode.status).toBe('end')
    expect(toolNode.records).toHaveLength(2)
    expect(toolNode.durationMs).toBe(450)
  })

  test('falls back to tool-name pairing for legacy records without call ids', () => {
    const view = buildActivityEpisodes([
      record({
        timestamp: 1,
        category: 'tool',
        event_type: 'tool_start',
        tool_name: 'bash',
        message: '调用工具',
      }),
      record({
        timestamp: 2,
        category: 'tool',
        event_type: 'tool_end',
        tool_name: 'bash',
        message: '工具执行完成',
      }),
    ])

    expect(view.episodes[0]!.nodes).toHaveLength(1)
    expect(view.episodes[0]!.nodes[0]!.status).toBe('end')
  })

  test('keeps system and uncorrelated records in separate lanes', () => {
    const view = buildActivityEpisodes([
      record({ category: 'system', event_type: 'startup', turn_id: '', session_id: '', message: '启动' }),
      record({ event_type: 'compact', category: 'compression', turn_id: '', session_id: 'session-1', message: '压缩' }),
      record({ event_type: 'turn_start', turn_id: '', session_id: '', message: '旧记录' }),
    ])

    expect(view.episodes).toHaveLength(0)
    expect(view.systemRecords).toHaveLength(1)
    expect(view.unassignedRecords).toHaveLength(2)
  })

  test('filters episode nodes by category while retaining context episode shell', () => {
    const view = buildActivityEpisodes([
      record({ timestamp: 1, event_type: 'turn_start', message: '开始' }),
      record({
        timestamp: 2,
        category: 'tool',
        event_type: 'tool_start',
        tool_name: 'read',
        payload: { call_id: 'call-1' },
      }),
      record({
        timestamp: 3,
        category: 'tool',
        event_type: 'tool_end',
        tool_name: 'read',
        payload: { call_id: 'call-1' },
      }),
      record({ timestamp: 4, event_type: 'turn_end', message: '结束' }),
    ])

    const filtered = filterActivityEpisodes(view, 'tool')
    expect(filtered.episodes).toHaveLength(1)
    expect(filtered.episodes[0]!.nodes).toHaveLength(1)
    expect(filtered.episodes[0]!.nodes[0]!.label).toBe('read')
    expect(filtered.systemRecords).toHaveLength(0)
  })
})
