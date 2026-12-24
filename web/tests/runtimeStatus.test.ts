import { describe, expect, test } from 'bun:test'

import { runtimeStatusView } from '../src/components/workbench/runtimeStatus.ts'
import type { SessionRuntimeSnapshot } from '../src/types/runtime.ts'

function snapshot(status: SessionRuntimeSnapshot['status'] = 'ready'): SessionRuntimeSnapshot {
  return {
    sessionId: 'sid',
    status,
    workerId: 'worker:sid',
    cwd: '',
    protocolVersion: 1,
    revision: 7,
    eventEpoch: 'epoch',
    eventSeq: 7,
    oldestEventSeq: 1,
    activeRunIds: [],
    lastHeartbeatAt: Date.now(),
  }
}

describe('workbench Runtime status view', () => {
  test('connection state takes precedence over a stale ready snapshot', () => {
    expect(runtimeStatusView({
      snapshot: snapshot('ready'),
      recovering: false,
      connected: false,
      reconnectAttempts: 2,
      reconnectExhausted: false,
    })).toMatchObject({ label: '重连中', tone: 'warning' })
  })

  test('reports recovery and initial load failure without inventing a global session', () => {
    expect(runtimeStatusView({ recovering: true, connected: true, reconnectAttempts: 0, reconnectExhausted: false }))
      .toMatchObject({ label: '恢复中', tone: 'warning' })
    expect(runtimeStatusView({ recovering: false, connected: true, reconnectAttempts: 0, reconnectExhausted: false, loadFailed: true }))
      .toMatchObject({ label: '恢复失败', tone: 'danger' })
  })

  test('maps Runtime lifecycle states and keeps the replay cursor visible', () => {
    expect(runtimeStatusView({ snapshot: snapshot('busy'), recovering: false, connected: true, reconnectAttempts: 0, reconnectExhausted: false }))
      .toEqual({ label: '运行中', tone: 'success', detail: 'Runtime 正在工作 · 事件 7' })
    expect(runtimeStatusView({ snapshot: snapshot('waiting_user'), recovering: false, connected: true, reconnectAttempts: 0, reconnectExhausted: false }))
      .toEqual({ label: '等待确认', tone: 'warning', detail: '等待用户确认 · 事件 7' })
    expect(runtimeStatusView({ snapshot: snapshot('stopped'), recovering: false, connected: true, reconnectAttempts: 0, reconnectExhausted: false }))
      .toEqual({ label: '已停止', tone: 'muted', detail: 'Runtime 已停止 · 事件 7' })
  })
})
