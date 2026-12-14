/**
 * 模型选择器的行结构。
 *
 * 真机实测：开着 Magpie 网关 + Maxma + Kilo + Spark 直连四个渠道时，下拉里是
 * 236 条、7345px 的扁平长列表，没有搜索、没有折叠，想找一个模型只能滚到底。
 *
 * 这里只做纯数据：把「当前 / 最近 / 各渠道」编排成可折叠的分段，键盘只要顺着
 * 扁平化后的行移动即可。UI 侧不参与排序决策，改起来只改这一处。
 */

import type { ModelOption } from './modelOptions'
import { channelTail, shortModelName } from './modelOptions'

/** 最近选过的模型（只存 value，模型下线后自然消失，不会留下点不动的死项）。 */
export const MODEL_RECENTS_KEY = 'maxma.recent-models.v1'
export const MODEL_RECENTS_LIMIT = 5
/** 渠道展开后最多铺多少条：再长就不如直接搜，剩下的条数写在标题上。 */
export const CHANNEL_EXPAND_LIMIT = 60

export type PickerRow =
  | {
      kind: 'option'
      value: string
      label: string
      hint?: string
      group?: string
      /** 同名模型靠它区分：`Magpie 网关`、`Spark 直连`。 */
      badge?: string
      selected: boolean
    }
  | { kind: 'channel'; group: string; count: number; expanded: boolean }

export interface PickerSection {
  key: string
  title?: string
  /** 标题右侧的补充（条数等）。 */
  meta?: string
  rows: PickerRow[]
}

/** 查询串命中模型名、渠道名或内部 value 都算——用户可能记得渠道，也可能记得 id。 */
export function filterModelOptions(options: ModelOption[], query: string): ModelOption[] {
  const q = query.trim().toLowerCase()
  if (!q) return options
  return options.filter((option) => `${option.label} ${option.group ?? ''} ${option.value}`.toLowerCase().includes(q))
}

/** 按渠道切段，保持首次出现顺序（buildModelOptions 已经按渠道排好）。 */
export function groupModelOptions(options: ModelOption[]): { group: string; options: ModelOption[] }[] {
  const groups: { group: string; options: ModelOption[] }[] = []
  for (const option of options) {
    const name = option.group ?? ''
    const last = groups[groups.length - 1]
    if (last && last.group === name) last.options.push(option)
    else groups.push({ group: name, options: [option] })
  }
  return groups
}

function optionRow(option: ModelOption, currentValue: string, badge?: string): PickerRow {
  return {
    kind: 'option',
    value: option.value,
    label: option.label,
    group: option.group,
    badge,
    selected: option.value === currentValue,
  }
}

/**
 * 哪些模型名在不同渠道里撞了名。
 *
 * 真机现场：`loomy/spark-x2.6`（Magpie 网关）与 `spark-x2.6`（Spark 直连）短名
 * 一样，只看名字选错渠道，消息就直接打到一个没启动的本机网关上。只有撞名的才
 * 挂渠道徽标——每条都挂等于每条都没挂，反而更吵。
 */
export function ambiguousLabels(options: ModelOption[]): Set<string> {
  const groupsByLabel = new Map<string, Set<string>>()
  for (const option of options) {
    const name = shortModelName(option.label)
    const set = groupsByLabel.get(name) ?? new Set<string>()
    set.add(option.group ?? '')
    groupsByLabel.set(name, set)
  }
  const ambiguous = new Set<string>()
  for (const [name, groups] of groupsByLabel) if (groups.size > 1) ambiguous.add(name)
  return ambiguous
}

/**
 * 编排成段。
 *
 * - 有查询：命中项按渠道全展开，标题写命中数。
 * - 无查询：当前选择一条 → 最近用过的几条 → 其余渠道各占一行（折叠）。展开的
 *   渠道就地铺开，最多 CHANNEL_EXPAND_LIMIT 条。
 */
export function buildPickerSections(input: {
  options: ModelOption[]
  query: string
  currentValue: string
  recents: string[]
  expanded: string[]
}): PickerSection[] {
  const { options, query, currentValue, recents, expanded } = input
  const querying = query.trim().length > 0
  const current = options.find((option) => option.value === currentValue)
  // 只给撞名的条目挂渠道徽标，其余靠分组标题说话。
  const ambiguous = ambiguousLabels(options)
  const badgeFor = (option: ModelOption) =>
    ambiguous.has(shortModelName(option.label)) ? channelTail(option.group) : undefined

  if (querying) {
    const hits = filterModelOptions(options, query)
    return groupModelOptions(hits).map((group) => ({
      key: `hit:${group.group}`,
      title: group.group || undefined,
      meta: `${group.options.length}`,
      rows: group.options.map((option) => optionRow(option, currentValue, badgeFor(option))),
    }))
  }

  const sections: PickerSection[] = []
  if (current) {
    sections.push({
      key: 'current',
      title: '当前',
      rows: [optionRow(current, currentValue, badgeFor(current))],
    })
  }
  const recentOptions = recents
    .map((value) => options.find((option) => option.value === value))
    .filter((option): option is ModelOption => Boolean(option))
    .filter((option) => option.value !== currentValue)
    .slice(0, MODEL_RECENTS_LIMIT)
  if (recentOptions.length > 0) {
    sections.push({
      key: 'recents',
      title: '最近使用',
      rows: recentOptions.map((option) => optionRow(option, currentValue, badgeFor(option))),
    })
  }

  for (const group of groupModelOptions(options)) {
    const isExpanded = expanded.includes(group.group)
    if (!isExpanded) {
      sections.push({
        key: `channel:${group.group}`,
        rows: [{ kind: 'channel', group: group.group, count: group.options.length, expanded: false }],
      })
      continue
    }
    const shown = group.options.slice(0, CHANNEL_EXPAND_LIMIT)
    sections.push({
      key: `channel:${group.group}`,
      title: group.group || undefined,
      meta:
        group.options.length > CHANNEL_EXPAND_LIMIT
          ? `${shown.length}/${group.options.length}`
          : `${group.options.length}`,
      rows: shown.map((option) => optionRow(option, currentValue, badgeFor(option))),
    })
  }
  return sections
}

/** 键盘只认扁平顺序，渠道行也是可以用 Enter 展开/收起的一站。 */
export function flattenPickerRows(sections: PickerSection[]): PickerRow[] {
  return sections.flatMap((section) => section.rows)
}