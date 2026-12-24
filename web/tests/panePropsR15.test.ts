import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

import type { ChatTurn } from '../src/types'
import type { SessionRuntimeSnapshot } from '../src/types/runtime'
import {
  WorkbenchLiveDataContext,
  paneConsumesTurnStream,
  selectPanePropsForTab,
  type WorkbenchBasePaneProps,
  type WorkbenchLiveData,
} from '../src/components/workbench/paneProps'
import { WORKBENCH_PANES, availableWorkbenchTabs } from '../src/components/workbench/panes'
import { DEFAULT_PANE_ORDER, POPOUT_PANE_SET, POPOUT_PANES, WORKBENCH_TAB_SET } from '../src/lib/windowLayout'
import { buildRuntimeDiagnostics } from '../src/components/workbench/useRuntimeSnapshot'

const BASE: WorkbenchBasePaneProps = {
  isOpen: true,
  sessionId: 's-r15',
  cards: [],
  onArtifactAction: () => {},
  onRemoveCard: () => {},
}

function turns(label: string): ChatTurn[] {
  return [{ id: label }] as unknown as ChatTurn[]
}

describe('R15 Pane 注册表收敛与 props 隔离', () => {
  test('Pane 数量收敛为 9（素材/材料合并为资料），WorkbenchTab / popout / 可用 tabs 全部由注册表派生', () => {
    expect(WORKBENCH_PANES).toHaveLength(9)
    expect([...WORKBENCH_TAB_SET].sort()).toEqual([...DEFAULT_PANE_ORDER].sort())
    expect([...POPOUT_PANE_SET].sort()).toEqual([...POPOUT_PANES].sort())
    const webOnly = availableWorkbenchTabs({ desktop: false, browser: false })
    expect(webOnly).toEqual(WORKBENCH_PANES.filter((pane) => pane.requires === 'none').map((pane) => pane.id))
  })

  test('非聊天流 Pane 的 activeTab 与 allTurns 引用跨切换保持恒定，不随 token 流变化', () => {
    const liveA: WorkbenchLiveData = { allTurns: turns('a'), taskTrackerData: { a: 1 }, goalState: null }
    const liveB: WorkbenchLiveData = { allTurns: turns('b'), taskTrackerData: { b: 2 }, goalState: null }

    for (const tab of ['deck', 'canvas', 'materials', 'files', 'commands'] as const) {
      expect(paneConsumesTurnStream(tab)).toBe(false)
      const activeProps = selectPanePropsForTab(BASE, tab, { active: true }, liveA)
      const switchedProps = selectPanePropsForTab(BASE, tab, { active: false, browserActiveTab: 'files' }, liveB)
      expect(switchedProps.activeTab).toBe(tab) // 不跟随全局 activeTab 变动
      expect(switchedProps.visible).toBe(false)
      expect(Object.is(activeProps.allTurns, switchedProps.allTurns)).toBe(true)
      expect(switchedProps.allTurns).toHaveLength(0)
      expect(switchedProps.taskTrackerData).toBeNull()
      expect(switchedProps.overlayOpen).toBe(false)
    }
  })

  test('消费聊天流的 Pane 与浏览器原生 Pane 拿到各自需要的动态字段', () => {
    const liveA: WorkbenchLiveData = { allTurns: turns('a'), taskTrackerData: null, goalState: null }
    const liveB: WorkbenchLiveData = { allTurns: turns('b'), taskTrackerData: null, goalState: null }
    expect(paneConsumesTurnStream('reasoning')).toBe(true)
    expect(paneConsumesTurnStream('tasks')).toBe(true)
    const tasksA = selectPanePropsForTab(BASE, 'tasks', { active: true }, liveA)
    const tasksB = selectPanePropsForTab(BASE, 'tasks', { active: true }, liveB)
    expect(tasksB.allTurns).toBe(liveB.allTurns)
    expect(tasksA.allTurns).not.toBe(tasksB.allTurns)

    const browserHidden = selectPanePropsForTab(BASE, 'browser', { active: false, browserActiveTab: 'deck', browserOverlayOpen: true })
    const browserShown = selectPanePropsForTab(BASE, 'browser', { active: true, browserActiveTab: 'browser', browserOverlayOpen: false })
    expect(browserHidden.activeTab).toBe('deck')
    expect(browserHidden.overlayOpen).toBe(true)
    expect(browserShown.activeTab).toBe('browser')
    expect(browserShown.overlayOpen).toBe(false)
  })

  test('buildRuntimeDiagnostics 按方案接口组装且不包含额外大对象，缺快照返回 null', () => {
    expect(buildRuntimeDiagnostics({ sessionId: 's1' })).toBeNull()
    const snapshot: SessionRuntimeSnapshot = {
      sessionId: 's1', status: 'busy', workerId: 'w', cwd: '', protocolVersion: 1, revision: 3,
      eventEpoch: 'ep', eventSeq: 3, oldestEventSeq: 1, activeRunIds: [], lastHeartbeatAt: 10,
    }
    const fixtureRun = {
      id: 'r1', runId: 'r1', sessionId: 's1', kind: 'task', state: 'succeeded', status: 'succeeded',
      title: 't', summary: '', materialIds: [], objectIds: [], receipt: null, createdAt: 1, updatedAt: 2,
    }
    const diag = buildRuntimeDiagnostics({
      sessionId: 's1',
      runtime: snapshot,
      runs: [fixtureRun],
      recentEvents: [{ type: 'tool_end', at: 11, ok: true }],
      sync: { deck: 'idle', canvas: 'pending' },
      metrics: { lastToolMs: 42, toolResultChars: 120 },
    })
    expect(diag).toEqual({
      sessionId: 's1',
      runtime: snapshot,
      runs: [fixtureRun],
      recentEvents: [{ type: 'tool_end', at: 11, ok: true }],
      sync: { deck: 'idle', canvas: 'pending' },
      metrics: { lastToolMs: 42, toolResultChars: 120 },
    })
    expect(WorkbenchLiveDataContext).toBeDefined()
  })

  test('WorkbenchHost 不再订阅 Runtime store 或整店 useWorkbenchStore，Runtime 刷新隔离在状态条内', () => {
    const hostSrc = readFileSync(new URL('../src/components/workbench/WorkbenchHost.tsx', import.meta.url), 'utf8')
    const stripSrc = readFileSync(new URL('../src/components/workbench/RuntimeStatusStrip.tsx', import.meta.url), 'utf8')
    expect(hostSrc).not.toContain('useSessionRuntimeStore')
    expect(hostSrc).not.toContain('useWorkbenchStore()')
    expect(stripSrc).toContain('useRuntimeSnapshot')
    expect(hostSrc).toContain('RuntimeStatusStrip')
    expect(hostSrc).toContain('RuntimeDiagnosticsDrawer')
  })
})
