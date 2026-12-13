/**
 * tests/branchSummary.test.ts — branchSummary.skipPrompt 语义（S6）。
 *
 * pi 文档：skipPrompt=true 时跳过询问并默认“不摘要”；不能解释成“默认摘要”。
 */

import { describe, expect, test } from 'bun:test'

import { resolveBranchSummary } from '../src/lib/branchSummary'

describe('branch summary 判定', () => {
  test('skipPrompt=false 时沿用用户勾选', () => {
    expect(resolveBranchSummary(false, true)).toBe(true)
    expect(resolveBranchSummary(false, false)).toBe(false)
  })

  test('skipPrompt=true 时强制不摘要，忽略残留勾选', () => {
    expect(resolveBranchSummary(true, true)).toBe(false)
    expect(resolveBranchSummary(true, false)).toBe(false)
  })
})
