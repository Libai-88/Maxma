import { describe, expect, test } from 'bun:test'
import { interfaceCueSamples, type InterfaceCue } from '../src/lib/interfaceSounds'
import { coworkNoticeCue, type CoworkNotice } from '../src/utils/coworkNotify'

describe('短提示音', () => {
  test('五种提示音有实际信号、衰减尾部与温和峰值', () => {
    const waves = (['resume', 'attention', 'interrupted', 'delivery', 'starter'] as InterfaceCue[]).map((cue) => {
      const samples = interfaceCueSamples(cue, 48_000)
      const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
      expect(samples.length / 48_000).toBeLessThan(0.3)
      expect(samples[0]).toBe(0)
      expect(Math.abs(samples[samples.length - 1])).toBeLessThan(0.00001)
      expect(peak).toBeGreaterThan(0.025)
      expect(peak).toBeLessThan(0.2)
      return samples.length
    })
    expect(new Set(waves).size).toBe(5)
  })

  test('普通完成不播放交付音，有新文件的批次和演示文稿送审才算交付', () => {
    const notice: CoworkNotice = { id: 1, task_id: 'task', task_title: '验收', type: 'cowork.run.completed', created_at: '' }
    expect(coworkNoticeCue(notice)).toBeNull()
    expect(coworkNoticeCue({ ...notice, delivery_count: 0 })).toBeNull()
    expect(coworkNoticeCue({ ...notice, delivery_count: 3 })).toBe('delivery')
    expect(coworkNoticeCue({ ...notice, type: 'cowork.deck.submitted' })).toBe('delivery')
    expect(coworkNoticeCue({ ...notice, type: 'cowork.approval.requested' })).toBe('attention')
    expect(coworkNoticeCue({ ...notice, type: 'cowork.run.failed' })).toBe('interrupted')
  })
})
