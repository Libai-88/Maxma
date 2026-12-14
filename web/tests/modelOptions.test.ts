import { describe, expect, test } from 'bun:test'

import { buildModelOptions, modelTriggerLabels, providerDisplayLabel } from '../src/lib/modelOptions.ts'
import type { ModelInfo } from '../src/types/chat.ts'

function model(patch: Partial<ModelInfo> & Pick<ModelInfo, 'provider' | 'name'>): ModelInfo {
  return { id: patch.name, contextWindow: 0, ...patch }
}

describe('模型下拉分组', () => {
  const models: ModelInfo[] = [
    model({ provider: 'kilo', name: 'nemotron-3.5-lightning-free', providerLabel: 'Maxma 免费模型' }),
    model({ provider: 'tao', name: 'kimi-k2.5:free', providerLabel: 'tao' }),
    model({ provider: 'kilo', name: 'deepseek-v4.1-flash-free', providerLabel: 'Maxma 免费模型' }),
    model({ provider: 'tao', name: 'claude-sonnet-4-5:free', providerLabel: 'tao', displayName: 'Claude Sonnet 4.5' }),
  ]

  test('同一渠道的模型排在一起，渠道名只说一次', () => {
    const options = buildModelOptions(models)
    expect(options.map((o) => o.group)).toEqual(['Maxma 免费模型', 'Maxma 免费模型', 'tao', 'tao'])
    expect(options[0].value).toBe('kilo::nemotron-3.5-lightning-free')
    expect(options[3].label).toBe('Claude Sonnet 4.5')
  })

  test('少写 providerLabel 时退回渠道 id，不出现空标题', () => {
    const options = buildModelOptions([model({ provider: 'deepseek', name: 'v4' })])
    expect(options[0].group).toBe('deepseek')
  })

  test('同渠道同名只留第一条（同步重复不该变成两行）', () => {
    const duplicated = [
      model({ provider: 'tao', name: 'glm-4.7:free', providerLabel: 'tao' }),
      model({ provider: 'tao', name: 'glm-4.7:free', providerLabel: 'tao' }),
    ]
    expect(buildModelOptions(duplicated)).toHaveLength(1)
  })
})

describe('渠道显示名', () => {
  test('有 label 就用 label——本机网关不该顶替成"Maxma 免费模型"', () => {
    expect(providerDisplayLabel({ id: 'magpie', label: 'Magpie 网关', builtin: true })).toBe('Magpie 网关')
  })

  test('没写 label 时 builtin 才兜底成 Maxma 免费模型', () => {
    expect(providerDisplayLabel({ id: 'opencode-zen', builtin: true })).toBe('Maxma 免费模型')
  })

  test('非 builtin 且没名字就退回渠道 id', () => {
    expect(providerDisplayLabel({ id: 'spark-direct' })).toBe('spark-direct')
  })

  test('全是空白也不产出一个空标题', () => {
    expect(providerDisplayLabel({ id: '  ', label: '   ' })).toBe('未命名渠道')
  })
})

describe('模型 pill 文案', () => {
  const options = buildModelOptions([
    model({ provider: 'maxma-free', name: 'spark-x2.6', providerLabel: 'Maxma 免费模型', displayName: 'loomy/spark-x2.6' }),
    model({ provider: 'auto', name: 'glm-5.4', providerLabel: 'Maxma 免费模型', displayName: 'auto/glm-5.4' }),
    model({ provider: 'local', name: 'qwen3-32b', providerLabel: '本地模型' }),
  ])

  test('pill 只留模型本名，渠道与原名进 title', () => {
    const labels = modelTriggerLabels('maxma-free::spark-x2.6', options)
    expect(labels.short).toBe('spark-x2.6')
    expect(labels.full).toBe('Maxma 免费模型 · loomy/spark-x2.6')
  })

  test('没有斜杠的模型名原样显示', () => {
    expect(modelTriggerLabels('local::qwen3-32b', options).short).toBe('qwen3-32b')
  })

  test('只去掉最后一段前缀，不误伤模型名自身的斜杠', () => {
    expect(modelTriggerLabels('auto::glm-5.4', options).short).toBe('glm-5.4')
  })

  test('选项里没有这个 key 时退回 key 本身，不显示空白', () => {
    expect(modelTriggerLabels('gone::model', options).short).toBe('gone::model')
    expect(modelTriggerLabels('gone::model', options).full).toBeUndefined()
  })

  test('短名在别的渠道撞车时，pill 补渠道尾词', () => {
    const ambiguous = buildModelOptions([
      model({ provider: 'magpie', name: 'spark-x2.6', providerLabel: 'Magpie 网关', displayName: 'loomy/spark-x2.6' }),
      model({ provider: 'spark-direct', name: 'spark-x2.6', providerLabel: 'Spark X2.6 直连', displayName: 'spark-x2.6' }),
    ])
    expect(modelTriggerLabels('magpie::spark-x2.6', ambiguous).short).toBe('spark-x2.6 · 网关')
    expect(modelTriggerLabels('spark-direct::spark-x2.6', ambiguous).short).toBe('spark-x2.6 · 直连')
  })

  test('不撞名就保持干净，不给自己加戏', () => {
    const solo = buildModelOptions([
      model({ provider: 'spark-direct', name: 'spark-x2.6', providerLabel: 'Spark X2.6 直连', displayName: 'spark-x2.6' }),
    ])
    expect(modelTriggerLabels('spark-direct::spark-x2.6', solo).short).toBe('spark-x2.6')
  })
})
