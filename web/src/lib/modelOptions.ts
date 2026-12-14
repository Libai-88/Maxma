/**
 * 模型下拉的数据整形：同一渠道的模型归到一组，重复条目只留一条。
 *
 * 为什么在纯函数里做：渠道一多，选择器里会同时出现「Maxma 免费模型」×4、
 * 「tao」×10 的扁平长表，用户滚两屏也看不出有哪几路可选。分组标题让渠道名
 * 只说一次；同名同渠道的重复条目（渠道同步时偶发）也只算一次。
 */

import type { ModelInfo } from '@/types/chat'

/**
 * 选择器里的渠道名。
 *
 * 真机上踩到的坑：`magpie`（本机网关，label「Magpie 网关」）被标了 `builtin`，
 * 于是它下面 220 个模型全挂在「Maxma 免费模型」标题下——渠道名和 /providers 页
 * 对不上，用户以为自己在用免费池，实际打的是本机网关。
 *
 * 有 label 就用 label；只有没写名字时才按 builtin 兜底。
 */
export function providerDisplayLabel(provider: {
  id?: string
  label?: string
  builtin?: boolean
}): string {
  const label = (provider.label ?? '').trim()
  if (label) return label
  if (provider.builtin) return 'Maxma 免费模型'
  return (provider.id ?? '').trim() || '未命名渠道'
}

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
/**
 * 去掉上游别名后的模型本名：`loomy/spark-x2.6` → `spark-x2.6`。
 *
 * 撞名判定和 pill 文案都看这一段——真机上 `loomy/spark-x2.6`（Magpie 网关）和
 * `spark-x2.6`（Spark 直连）完整标签不同，本名却一样，只看完整标签会漏判。
 */
export function shortModelName(label: string): string {
  const slash = label.lastIndexOf('/')
  return slash >= 0 ? label.slice(slash + 1) : label
}

export function modelTriggerLabels(
  key: string,
  options: ModelOption[],
): { short: string; full?: string } {
  const option = options.find((item) => item.value === key)
  if (!option) return { short: key }
  const name = shortModelName(option.label)
  // 短名在别的渠道里也出现时，pill 光写 `spark-x2.6` 分不出是「Magpie 网关」还是
  // 「Spark 直连」——真机就是因为这个把消息打到没启动的本机网关上。撞名才补渠道尾词。
  const collides = options.some(
    (item) => item.group !== option.group && shortModelName(item.label) === name,
  )
  return {
    short: collides ? `${name} · ${channelTail(option.group)}` : name,
    full: `${option.group} · ${option.label}`,
  }
}

/** 渠道名里最能区分的那一段：`Spark X2.6 直连` → `直连`，`Magpie 网关` → `网关`。 */
export function channelTail(group: string | undefined): string {
  // 括号里通常是补充说明（`Jet Hub 自动（临期优先）`），去掉再取最后一段。
  const cleaned = (group ?? '').replace(/（[^）]*）|\([^)]*\)/g, '').trim()
  const parts = cleaned.split(/\s+/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : ''
}
