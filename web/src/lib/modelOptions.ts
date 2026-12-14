/**
 * 模型下拉的数据整形：同一渠道的模型归到一组，重复条目只留一条。
 *
 * 为什么在纯函数里做：渠道一多，选择器里会同时出现「Maxma 免费模型」×4、
 * 「tao」×10 的扁平长表，用户滚两屏也看不出有哪几路可选。分组标题让渠道名
 * 只说一次；同名同渠道的重复条目（渠道同步时偶发）也只算一次。
 */

import type { ModelInfo } from '@/types/chat'

export interface ModelOption {
  /** `provider::name` —— 现有选择器一直用这个作为唯一键。 */
  value: string
  label: string
  /** 渠道显示名；缺省退回渠道 id。 */
  group: string
}

export function buildModelOptions(models: ModelInfo[]): ModelOption[] {
  const byGroup = new Map<string, ModelOption[]>()
  const seen = new Set<string>()

  for (const model of models) {
    const value = `${model.provider}::${model.name}`
    if (seen.has(value)) continue
    seen.add(value)
    const group = (model.providerLabel ?? '').trim() || model.provider
    const option: ModelOption = { value, label: model.displayName || model.name, group }
    const bucket = byGroup.get(group)
    if (bucket) bucket.push(option)
    else byGroup.set(group, [option])
  }

  // Map 的插入顺序就是渠道第一次出现的顺序，按它铺开即可保持原有优先级。
  return [...byGroup.values()].flat()
}

/**
 * 输入框底部那枚 pill 上写什么。
 *
 * 条目是 `上游别名/模型`（loomy/spark-x2.6、auto/glm-5.4）——前缀在 24px 高的
 * 按钮上只占地方，829 窗口实测带上前缀要 133px 才勉强放得下。所以 pill 只留
 * 最后一个 `/` 之后的模型本名，全名（渠道 · 原名）交给 title。
 */
export function modelTriggerLabels(
  key: string,
  options: ModelOption[],
): { short: string; full?: string } {
  const option = options.find((item) => item.value === key)
  if (!option) return { short: key }
  const slash = option.label.lastIndexOf('/')
  return {
    short: slash >= 0 ? option.label.slice(slash + 1) : option.label,
    full: `${option.group} · ${option.label}`,
  }
}
