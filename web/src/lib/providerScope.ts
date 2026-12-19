import type { ProviderConfig } from '@/types'

export interface PluginModelRef {
  provider: string
  name: string
  displayName?: string
}

export interface ModelScopeRow {
  key: string
  provider: string
  model: string
  label: string
}

export interface ModelScopeGroup {
  provider: string
  label: string
  rows: ModelScopeRow[]
}

/**
 * 模型范围候选：先列已启用渠道的模型，再补插件注入的模型；按 `provider/model` 去重。
 * 停用渠道的模型不会出现在范围里，避免把不可用模型记进设置。
 */
export function buildModelScopeRows(
  providers: readonly ProviderConfig[],
  pluginModels: readonly PluginModelRef[],
): ModelScopeRow[] {
  const rows: ModelScopeRow[] = []
  const seen = new Set<string>()
  for (const provider of providers) {
    if (provider.enabled === false) continue
    const providerId = provider.id ?? provider.label
    for (const model of provider.models ?? []) {
      const key = `${providerId}/${model}`
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({ key, provider: providerId, model, label: provider.label })
    }
  }
  for (const model of pluginModels) {
    const key = `${model.provider}/${model.name}`
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({ key, provider: model.provider, model: model.name, label: model.displayName || model.name })
  }
  return rows
}

/** 按渠道分组，保持首次出现的顺序，供可折叠的范围列表使用。 */
export function groupModelScopeRows(rows: readonly ModelScopeRow[]): ModelScopeGroup[] {
  const groups = new Map<string, ModelScopeGroup>()
  for (const row of rows) {
    const group = groups.get(row.provider)
    if (group) group.rows.push(row)
    else groups.set(row.provider, { provider: row.provider, label: row.label, rows: [row] })
  }
  return [...groups.values()]
}

/** 搜索模型或渠道名；查询为空时返回原数组，命中但无匹配项的分组被丢弃。 */
export function filterModelScopeGroups(groups: ModelScopeGroup[], query: string): ModelScopeGroup[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return groups
  return groups
    .map((group) => ({
      ...group,
      rows: group.rows.filter((row) =>
        `${row.provider}/${row.model} ${group.label}`.toLowerCase().includes(normalized),
      ),
    }))
    .filter((group) => group.rows.length > 0)
}
