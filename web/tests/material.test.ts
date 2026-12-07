import { describe, expect, test } from 'bun:test'
/**
 * 材质的存储口径与密度同构：只认两个值，其它一律回落到默认（paper）。
 * 这条守的是"被手改坏的 localStorage 不能让界面卡在未知材质"。
 *
 * 另外两条守的是**零影响契约**：paper 是默认值，必须不写 data-material，
 * 否则 liquid-glass.css 里任何以 [data-material] 开头的规则都会命中，
 * 现有外观被悄悄改掉。
 */
import { DEFAULT_MATERIAL, normalizeMaterial } from '../src/lib/material.ts'

describe('normalizeMaterial', () => {
  test('认得出两个已知材质', () => {
    expect(normalizeMaterial('paper')).toBe('paper')
    expect(normalizeMaterial('liquid')).toBe('liquid')
  })

  test('未设置 / 空值回落到默认', () => {
    expect(normalizeMaterial(null)).toBe(DEFAULT_MATERIAL)
    expect(normalizeMaterial(undefined)).toBe(DEFAULT_MATERIAL)
    expect(normalizeMaterial('')).toBe(DEFAULT_MATERIAL)
  })

  test('未知字符串与类型一律回落', () => {
    expect(normalizeMaterial('glass')).toBe(DEFAULT_MATERIAL)
    expect(normalizeMaterial('LIQUID')).toBe(DEFAULT_MATERIAL)
    expect(normalizeMaterial(1)).toBe(DEFAULT_MATERIAL)
    expect(normalizeMaterial({})).toBe(DEFAULT_MATERIAL)
  })

  test('默认是 paper——液态玻璃必须是显式选择', () => {
    expect(DEFAULT_MATERIAL).toBe('paper')
  })
})
