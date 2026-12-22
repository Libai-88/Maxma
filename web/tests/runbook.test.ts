/**
 * 工作流状态机：阶段推导、大纲闸门、导出前的视觉复查有效期。
 */
import { describe, expect, test } from 'bun:test'

import {
  applyRunbookOperation,
  buildBlockers,
  createRunbookState,
  exportBlockers,
  markRunbookReviewed,
  normalizeRunbookState,
  runbookStageOf,
  runbookSummary,
} from '@/lib/runbook'
import { createDefaultProject, normalizeDesignProject } from '@/components/workbench/design/canvasModel'

describe('工作台工作流', () => {
  test('阶段从 brief 推到 plan，再到 build', () => {
    let state = createRunbookState()
    expect(runbookStageOf(state, 0)).toBe('brief')
    expect(buildBlockers(state).map((item) => item.code)).toContain('PLAN_NOT_APPROVED')

    state = applyRunbookOperation(state, { op: 'set_brief', audience: '管理层', goal: '季度复盘', pageCount: 6 })
    expect(runbookStageOf(state, 0)).toBe('research')
    expect(buildBlockers(state).length).toBeGreaterThan(0)

    state = applyRunbookOperation(state, {
      op: 'add_research',
      findings: [{ kind: 'case', finding: '同类复盘常用 结论→数据→计划 结构', source: 'https://example.test/case' }],
    })
    expect(runbookStageOf(state, 0)).toBe('plan')

    state = applyRunbookOperation(state, {
      op: 'set_outline',
      items: [
        { layout: 'cover', title: '季度复盘', point: 'Q3 结论' },
        { layout: 'stats', title: '关键数字', point: '复购增长 12%' },
      ],
    })
    expect(state.plan).toHaveLength(2)
    expect(state.planApproved).toBe(false)
    expect(buildBlockers(state).length).toBeGreaterThan(0)

    state = applyRunbookOperation(state, { op: 'approve_outline' })
    expect(state.planApproved).toBe(true)
    expect(runbookStageOf(state, 0)).toBe('build')
    expect(buildBlockers(state)).toEqual([])
  })

  test('视觉审阅有有效期：改稿后复查失效', () => {
    let state = applyRunbookOperation(createRunbookState(), {
      op: 'set_outline',
      items: [{ title: '封面', point: '主题' }],
    })
    state = applyRunbookOperation(state, { op: 'approve_outline' })
    expect(exportBlockers(state, 3).map((item) => item.code)).toContain('REVIEW_STALE')
    state = markRunbookReviewed(state, 3)
    expect(exportBlockers(state, 3)).toEqual([])
    // 同 revision 仍有效；再改一版（revision=4）就失效
    expect(exportBlockers(state, 4).map((item) => item.code)).toContain('REVIEW_STALE')
  })

  test('skip_stage 与 fast 模式可显式跳过阶段', () => {
    const skipped = applyRunbookOperation(createRunbookState(), {
      op: 'skip_stage',
      stages: ['research', 'plan'],
    })
    expect(buildBlockers(skipped)).toEqual([])
    const fast = applyRunbookOperation(createRunbookState(), { op: 'set_mode', mode: 'fast' })
    expect(runbookStageOf(fast, 0)).toBe('done')
    expect(exportBlockers(fast, 0)).toEqual([])
  })

  test('画布项目默认带工作流，规范化后保留', () => {
    const project = createDefaultProject('测试')
    expect(project.runbook?.mode).toBe('guided')
    expect(project.runbook?.planApproved).toBe(false)
    const normalized = normalizeDesignProject(JSON.parse(JSON.stringify(project)))
    expect(normalized.runbook?.version).toBe(1)
  })

  test('工作流状态可规范化与摘要', () => {
    const state = applyRunbookOperation(createRunbookState(), {
      op: 'set_brief',
      audience: '客户',
      goal: '方案汇报',
      constraints: ['不要超过 10 页'],
    })
    const normalized = normalizeRunbookState(JSON.parse(JSON.stringify(state)))
    expect(normalized?.brief.goal).toBe('方案汇报')
    const summary = runbookSummary(normalized, 0)
    expect(summary?.stage).toBe('research')
    expect(summary?.blockers.length).toBeGreaterThan(0)
  })
})
