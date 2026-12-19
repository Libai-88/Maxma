import { describe, expect, test } from 'bun:test'

import {
  buildPlanDiff,
  formatRemainingDuration,
  plainPlanStepText,
  planTimeTone,
  remainingFraction,
} from '../src/components/cowork/planApprovalModel'

describe('plan approval model', () => {
  test('diff keeps context and reports only changed lines', () => {
    const before = 'a\nb\nc\nd\ne'
    const after = 'a\nb\nc\nd\ninserted\ne'
    const diff = buildPlanDiff(before, after)

    expect(diff.added).toBe(1)
    expect(diff.removed).toBe(0)
    expect(diff.lines.map((line) => [line.kind, line.text])).toEqual([
      ['same', 'c'],
      ['same', 'd'],
      ['added', 'inserted'],
      ['same', 'e'],
    ])
    expect(diff.lines.at(-1)?.newLine).toBe(6)
  })

  test('diff removes lines without losing the trailing context line number', () => {
    const diff = buildPlanDiff('a\nremove\nb', 'a\nb')

    expect(diff.added).toBe(0)
    expect(diff.removed).toBe(1)
    expect(diff.lines.map((line) => [line.kind, line.text, line.newLine])).toEqual([
      ['same', 'a', 1],
      ['removed', 'remove', null],
      ['same', 'b', 2],
    ])
  })

  test('countdown formatting, tone, and fraction follow expires_at', () => {
    expect(formatRemainingDuration(125_000)).toBe('02:05')
    expect(formatRemainingDuration(3_725_000)).toBe('1:02:05')
    expect(planTimeTone(null)).toBe('neutral')
    expect(planTimeTone(60_000)).toBe('urgent')
    expect(planTimeTone(0)).toBe('expired')
    expect(remainingFraction('2026-01-01T00:00:00.000Z', '2026-01-01T00:10:00.000Z', 300_000)).toBe(0.5)
  })

  test('step navigation strips inline markup without changing the source text', () => {
    expect(plainPlanStepText('**盘点工作区资料** `brief.txt`')).toBe('盘点工作区资料 brief.txt')
  })
})
