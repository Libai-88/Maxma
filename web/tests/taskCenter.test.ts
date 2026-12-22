import { beforeEach, describe, expect, test } from 'bun:test'

import {
  normalizeDecisionSession,
  pendingDecisionCount,
  runbookStageHint,
  runbookStageLabel,
} from '../src/lib/taskCenter.ts'
import {
  applyRunbookOperation,
  createRunbookState,
  markRunbookReviewed,
  runbookSummary,
} from '../src/lib/runbook.ts'
import { useTaskRunbooksStore } from '../src/stores/taskRunbooks.ts'
import type { ChatTurn } from '../src/types/index.ts'

function turnWithPendingInteraction(id = 'interaction-1'): ChatTurn {
  return {
    id: 'turn-1',
    userMessage: '执行任务',
    refs: [],
    finalAnswer: null,
    events: [{
      kind: 'tool',
      name: 'ask_user',
      input: '{}',
      output: null,
      elapsed: null,
      status: 'running',
      interaction: {
        question: '继续吗？',
        mode: 'confirm',
        options: ['继续', '停止'],
        interactionId: id,
        submitted: false,
      },
    }],
  }
}

describe('任务与决策中心投影', () => {
  test('会话键归一化与非法值回退', () => {
    expect(normalizeDecisionSession('abc_123-X')).toBe('abc_123-X')
    expect(normalizeDecisionSession('')).toBe('global')
    expect(normalizeDecisionSession('bad session!')).toBe('global')
    expect(normalizeDecisionSession(undefined)).toBe('global')
  })

  test('待决定数量合并待处理提问与待确认计划', () => {
    const turns = [turnWithPendingInteraction()]
    expect(pendingDecisionCount(turns)).toBe(1)
    const planTurn: ChatTurn = {
      id: 'turn-2',
      userMessage: '做计划',
      refs: [],
      finalAnswer: null,
      events: [],
      planCard: { planId: 'p1', steps: ['一', '二'], planText: '计划', status: 'pending' },
    }
    expect(pendingDecisionCount([...turns, planTurn])).toBe(2)
    planTurn.planCard!.status = 'approved'
    expect(pendingDecisionCount([...turns, planTurn])).toBe(1)
    expect(pendingDecisionCount([])).toBe(0)
  })

  test('阶段标签覆盖完整生命周期', () => {
    expect(runbookStageLabel('brief')).toBe('对齐目标')
    expect(runbookStageLabel('research')).toBe('资料研究')
    expect(runbookStageLabel('plan')).toBe('方案大纲')
    expect(runbookStageLabel('build')).toBe('制作中')
    expect(runbookStageLabel('review')).toBe('视觉审阅')
    expect(runbookStageLabel('done')).toBe('已完成')
  })

  test('阶段提示按真实 runbook 状态推进，且区分演示与画布', () => {
    const revision = 7
    let state = createRunbookState('guided')
    expect(runbookSummary(state, revision)?.stage).toBe('brief')
    expect(runbookStageHint(runbookSummary(state, revision)!, 'deck')).toBe('等待补齐目标与受众')

    state = applyRunbookOperation(state, { op: 'set_brief', brief: { goal: '发布新品', audience: '客户' } })
    expect(runbookSummary(state, revision)?.stage).toBe('research')
    expect(runbookStageHint(runbookSummary(state, revision)!, 'canvas')).toBe('等待资料研究与参考收集')

    state = applyRunbookOperation(state, { op: 'add_research', findings: [{ finding: '案例 A', kind: 'case' }] })
    expect(runbookSummary(state, revision)?.stage).toBe('plan')
    expect(runbookStageHint(runbookSummary(state, revision)!, 'deck')).toBe('等待生成逐页大纲')
    expect(runbookStageHint(runbookSummary(state, revision)!, 'canvas')).toBe('等待生成方案')

    state = applyRunbookOperation(state, {
      op: 'set_outline',
      items: [{ title: '第一页' }, { title: '第二页' }],
    })
    expect(runbookStageHint(runbookSummary(state, revision)!, 'deck')).toBe('大纲 2 项待确认')

    state = applyRunbookOperation(state, { op: 'approve_outline' })
    expect(runbookSummary(state, revision)?.stage).toBe('build')
    expect(runbookStageHint(runbookSummary(state, revision)!, 'deck')).toBe('方案已确认，正在制作')

    state = markRunbookReviewed(state, revision + 1)
    expect(runbookSummary(state, revision + 2)?.stage).toBe('review')
    expect(runbookStageHint(runbookSummary(state, revision + 2)!, 'canvas')).toBe('修改后等待重新审阅')

    state = markRunbookReviewed(state, revision + 2)
    expect(runbookSummary(state, revision + 2)?.stage).toBe('done')
    expect(runbookStageHint(runbookSummary(state, revision + 2)!, 'deck')).toBe('阶段已完成，可导出或继续修改')

    expect(runbookStageHint(runbookSummary(createRunbookState('fast'), 1)!, 'deck')).toBe('快速模式，无需阶段确认')
  })
})

describe('创作阶段快照仓库', () => {
  beforeEach(() => {
    useTaskRunbooksStore.setState({ entries: {} })
  })

  test('按面板注册、同内容去重、可清理', () => {
    const summary = runbookSummary(createRunbookState('guided'), 1)!
    const store = useTaskRunbooksStore.getState()
    store.register({ surface: 'deck', sessionKey: 's-1', title: '季度汇报', summary, updatedAt: 10 })
    const first = useTaskRunbooksStore.getState().entries
    expect(Object.keys(first)).toEqual(['deck:s-1'])
    expect(first['deck:s-1']?.sessionKey).toBe('s-1')

    const before = useTaskRunbooksStore.getState().entries
    useTaskRunbooksStore.getState().register({ surface: 'deck', sessionKey: 's-1', title: '季度汇报', summary, updatedAt: 99 })
    expect(useTaskRunbooksStore.getState().entries).toBe(before)

    useTaskRunbooksStore.getState().register({ surface: 'canvas', sessionKey: 'bad session!', title: '海报', summary, updatedAt: 20 })
    expect(Object.keys(useTaskRunbooksStore.getState().entries)).toContain('canvas:global')

    useTaskRunbooksStore.getState().clear('deck', 's-1')
    expect(Object.keys(useTaskRunbooksStore.getState().entries)).toEqual(['canvas:global'])
  })

  test('runbook 新增经验会刷新快照', () => {
    const base = runbookSummary(createRunbookState('guided'), 1)!
    const store = useTaskRunbooksStore.getState()
    store.register({ surface: 'deck', sessionKey: 's-2', title: '季度汇报', summary: base, updatedAt: 10 })
    const withLesson = runbookSummary(
      applyRunbookOperation(createRunbookState('guided'), { op: 'add_lesson', lesson: '封面先给结论' }),
      1,
    )!
    useTaskRunbooksStore.getState().register({ surface: 'deck', sessionKey: 's-2', title: '季度汇报', summary: withLesson, updatedAt: 20 })
    expect(useTaskRunbooksStore.getState().entries['deck:s-2']?.summary.lessons).toEqual(['封面先给结论'])
  })
})
