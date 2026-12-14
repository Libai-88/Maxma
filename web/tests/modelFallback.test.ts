import { describe, expect, it } from 'bun:test'

import { readModelFallback } from '../src/lib/modelFallback.ts'

const from = { provider_id: 'magpie', model: 'loomy/spark-x2.6', label: 'Magpie 网关' }
const to = { provider_id: 'spark-direct', model: 'spark-x2.6', label: 'Spark X2.6 直连' }

describe('降级事件结构化读取', () => {
  it('完整载荷读出 from/to/reason', () => {
    const data = readModelFallback({ from, to, reason: '本机模型不可达：ECONNREFUSED' })
    expect(data).toEqual({
      from: { providerId: 'magpie', model: 'loomy/spark-x2.6', label: 'Magpie 网关' },
      to: { providerId: 'spark-direct', model: 'spark-x2.6', label: 'Spark X2.6 直连' },
      reason: '本机模型不可达：ECONNREFUSED',
    })
  })

  it('缺 provider_id 就判为不可用，退回纯文本通知', () => {
    expect(readModelFallback({ from: { model: 'x', label: 'A' }, to, reason: '' })).toBeNull()
    expect(readModelFallback({ from, to: { provider_id: 'p', label: 'B' }, reason: '' })).toBeNull()
  })

  it('label 空白时用 provider_id 顶上，不出现空标题', () => {
    const data = readModelFallback({ from: { ...from, label: '   ' }, to, reason: '' })
    expect(data?.from.label).toBe('magpie')
  })

  it('没有 data 或 data 不是对象时返回 null', () => {
    expect(readModelFallback(undefined)).toBeNull()
    expect(readModelFallback(null as unknown as Record<string, unknown>)).toBeNull()
  })
})