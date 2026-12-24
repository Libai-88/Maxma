/**
 * 验收判据：页面上的数据必须能对到研究记录里的出处；没研究记录的稿子只提醒不拦。
 */
import { describe, expect, test } from 'bun:test'

import { exportRubricBlockers, extractClaimNumbers, evaluateDeckRubric, normalizeNumber } from '@/lib/deckRubric'
import { auditDeck } from '@/lib/deckAudit'
import { applyDeckOperations } from '@/lib/deckOperations'
import { createDeckDoc } from '@/lib/deckLayouts'
import { applyRunbookOperation, createRunbookState, exportBlockers, markRunbookReviewed } from '@/lib/runbook'

function deckWithNumbers(): ReturnType<typeof createDeckDoc> {
  let deck = createDeckDoc({ title: '季度复盘' })
  deck = applyDeckOperations(deck, [
    { op: 'add_slide', layout: 'stats', title: '复购贡献增长 12%', stats: [{ value: '128%', label: '同比增速' }] },
    { op: 'add_slide', layout: 'title-bullets', title: '渠道成本下降 4%', bullets: ['新客转化持平'] },
  ]).deck
  return deck
}

function withResearch(deck: ReturnType<typeof createDeckDoc>, findings: Array<{ finding: string; source?: string }>) {
  let runbook = createRunbookState('guided')
  if (findings.length > 0) {
    runbook = applyRunbookOperation(runbook, {
      op: 'add_research',
      findings: findings.map((item) => ({ kind: 'fact', ...item, source: item.source ?? 'https://example.test/a' })),
    })
  }
  return { ...deck, runbook }
}

describe('数字抽取', () => {
  test('带单位或量级够大的数字才算数据', () => {
    expect(extractClaimNumbers('复购贡献增长 12%')).toEqual(['12'])
    expect(extractClaimNumbers('季度营收 4.2 亿')).toEqual(['4.2'])
    expect(extractClaimNumbers('同比 128')).toEqual(['128'])
    expect(extractClaimNumbers('三步走：试点、复盘、推广')).toEqual([])
    expect(extractClaimNumbers('2026 年规划')).toEqual([])
    expect(extractClaimNumbers('第 3 页')).toEqual([])
    expect(extractClaimNumbers('No.8 方案')).toEqual([])
  })

  test('千分位与尾随零归一化后可比', () => {
    expect(normalizeNumber('1,280')).toBe('1280')
    expect(normalizeNumber('12.0')).toBe('12')
    expect(normalizeNumber('007')).toBe('7')
    expect(extractClaimNumbers('预算 1,280 元')).toEqual(['1280'])
    expect(extractClaimNumbers('占比 12.0%')).toEqual(['12'])
  })
})

describe('来源判据', () => {
  test('数字能对上研究记录时没有来源问题', () => {
    const deck = withResearch(deckWithNumbers(), [
      { finding: '行业复盘显示复购贡献增长 12%，同比 128%' },
      { finding: '渠道成本下降 4%' },
    ])
    const rubric = evaluateDeckRubric(deck, deck.runbook)
    expect(rubric.findings.filter((item) => item.code === 'NUMBER_NEEDS_SOURCE')).toEqual([])
    expect(rubric.coverage).toMatchObject({ factualPages: 2, sourcedPages: 2, researchCount: 2 })
    expect(rubric.blockers).toEqual([])
  })

  test('有研究记录但数字对不上 → 阻断项，并列出数字', () => {
    const deck = withResearch(deckWithNumbers(), [{ finding: '行业复盘显示复购贡献增长 12%，渠道成本下降 4%' }])
    const rubric = evaluateDeckRubric(deck, deck.runbook)
    const missing = rubric.findings.filter((item) => item.code === 'NUMBER_NEEDS_SOURCE')
    expect(missing.length).toBeGreaterThan(0)
    expect(missing[0]?.level).toBe('blocker')
    expect(rubric.coverage.unsourcedNumbers).toContain('128')
    expect(rubric.blockers.some((item) => item.code === 'NUMBER_NEEDS_SOURCE')).toBe(true)
    // 覆盖率 1/2，不低于一半 → 不触发 RESEARCH_LINK 阻断
    expect(rubric.blockers.some((item) => item.code === 'RESEARCH_LINK')).toBe(false)
  })

  test('覆盖率低于一半 → RESEARCH_LINK 阻断', () => {
    const deck = withResearch(deckWithNumbers(), [{ finding: '一句与页面数据无关的结论' }])
    const rubric = evaluateDeckRubric(deck, deck.runbook)
    expect(rubric.coverage.sourcedPages).toBe(0)
    expect(rubric.blockers.some((item) => item.code === 'RESEARCH_LINK')).toBe(true)
  })

  test('没有研究记录或快速模式时只提醒不阻断', () => {
    const noResearch = deckWithNumbers()
    const rubricNoResearch = evaluateDeckRubric(noResearch, noResearch.runbook)
    expect(rubricNoResearch.blockers).toEqual([])
    expect(rubricNoResearch.findings.every((item) => item.level === 'warning')).toBe(true)

    const fastDeck = { ...withResearch(deckWithNumbers(), [{ finding: '无关结论' }]), runbook: applyRunbookOperation(createRunbookState('guided'), { op: 'set_mode', mode: 'fast' }) }
    const rubricFast = evaluateDeckRubric(fastDeck, fastDeck.runbook)
    expect(rubricFast.blockers).toEqual([])
  })

  test('研究只有一条却要支撑多页数据 → 提示来源单薄', () => {
    const deck = withResearch(deckWithNumbers(), [{ finding: '复购贡献增长 12%，同比 128%，渠道成本下降 4%' }])
    const rubric = evaluateDeckRubric(deck, deck.runbook)
    expect(rubric.findings.some((item) => item.code === 'RESEARCH_THIN' && item.level === 'warning')).toBe(true)
    expect(rubric.blockers).toEqual([])
  })
})

describe('与体检、导出闸门的衔接', () => {
  test('判据阻断计入体检 high 并拉低结论等级', () => {
    const deck = withResearch(deckWithNumbers(), [{ finding: '一句与页面数据无关的结论' }])
    const report = auditDeck(deck)
    expect(report.issues.some((issue) => issue.code === 'NUMBER_NEEDS_SOURCE' && issue.severity === 'high')).toBe(true)
    expect(report.verdict).toBe('needs-work')
    expect(report.coverage?.factualPages).toBe(2)
    expect(report.summary).toContain('事实页来源覆盖')
  })

  test('没有研究记录时体检只记 medium，不判 needs-work', () => {
    const deck = deckWithNumbers()
    const report = auditDeck(deck)
    const numberIssue = report.issues.find((issue) => issue.code === 'NUMBER_NEEDS_SOURCE')
    expect(numberIssue?.severity).toBe('medium')
    expect(report.verdict).not.toBe('needs-work')
  })

  test('exportBlockers 并入判据阻断项；fast 模式下一律放行', () => {
    let state = applyRunbookOperation(createRunbookState(), { op: 'add_research', finding: '复购增长 12%', source: 'https://example.test/a' })
    state = applyRunbookOperation(state, { op: 'set_outline', items: [{ title: '封面' }] })
    state = applyRunbookOperation(state, { op: 'approve_outline' })
    state = markRunbookReviewed(state, 0)
    const extra = [{ code: 'NUMBER_NEEDS_SOURCE', stage: 'review' as const, message: '第 2 页 128 没有出处' }]
    expect(exportBlockers(state, 0)).toEqual([])
    expect(exportBlockers(state, 0, extra).map((item) => item.code)).toEqual(['NUMBER_NEEDS_SOURCE'])

    const fast = applyRunbookOperation(state, { op: 'set_mode', mode: 'fast' })
    expect(exportBlockers(fast, 99, extra)).toEqual([])
  })

  test('exportRubricBlockers 只挑来源类 high，并压成导出阻断项', () => {
    const issues = [
      { severity: 'high', code: 'NUMBER_NEEDS_SOURCE', message: '第 2 页的数据没有出处', fix: '补 add_research 或删掉数字' },
      { severity: 'high', code: 'TEXT_HEAVY', message: '这页字太多', fix: '精简文案' },
      { severity: 'medium', code: 'RESEARCH_LINK', message: '覆盖率偏低', fix: '补证据' },
    ]
    const blockers = exportRubricBlockers(issues)
    expect(blockers).toEqual([
      { code: 'NUMBER_NEEDS_SOURCE', stage: 'review', message: '第 2 页的数据没有出处——补 add_research 或删掉数字' },
    ])
  })
})
