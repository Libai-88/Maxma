import { describe, expect, test } from 'bun:test'

import {
  CODE_SCALE_STORAGE_KEY,
  DEFAULT_CODE_SCALE,
  DEFAULT_UI_SCALE,
  normalizeTypographyScale,
  UI_SCALE_STORAGE_KEY,
} from '../src/lib/typography.ts'

describe('typography scale', () => {
  test('accepts the four known steps and falls back to standard', () => {
    expect(normalizeTypographyScale('compact')).toBe('compact')
    expect(normalizeTypographyScale('standard')).toBe('standard')
    expect(normalizeTypographyScale('large')).toBe('large')
    expect(normalizeTypographyScale('xlarge')).toBe('xlarge')
    expect(normalizeTypographyScale('huge')).toBe('standard')
    expect(normalizeTypographyScale(null)).toBe('standard')
  })

  test('defaults and storage keys stay stable', () => {
    expect(DEFAULT_UI_SCALE).toBe('standard')
    expect(DEFAULT_CODE_SCALE).toBe('standard')
    expect(UI_SCALE_STORAGE_KEY).toBe('maxma.ui_scale')
    expect(CODE_SCALE_STORAGE_KEY).toBe('maxma.code_scale')
  })
})
