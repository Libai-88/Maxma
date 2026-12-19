export type MemoryLayerKey = 'persona' | 'project' | 'session' | 'unscoped'
export type MemorySourceKind = 'session' | 'project' | 'identifier' | 'none'

export interface MemoryLedgerFact {
  id: string
  content: string
  category: string
  updatedAt: string
  scope?: 'persona' | 'project' | 'session'
  source?: string
}

export interface MemoryLedgerSourceSession {
  session_id: string
  name?: string
}

export interface MemoryLedgerSourceProject {
  id: string
  title: string
}

export interface ResolvedMemorySource {
  kind: MemorySourceKind
  label: string
  raw: string
  kindLabel: string
}

export interface MemoryLedgerEntry extends MemoryLedgerFact {
  layer: MemoryLayerKey
  sourceInfo: ResolvedMemorySource
}

export interface MemoryLedgerSection {
  key: MemoryLayerKey
  label: string
  description: string
  entries: MemoryLedgerEntry[]
}

export interface MemoryConflictRecord {
  timestamp?: string
  action?: string
  mode?: string
  result?: {
    persona?: number
    projects?: number
    sessions?: number
  }
  ids?: unknown[]
  kept?: string
  reason?: string
  [key: string]: unknown
}

export const MEMORY_LAYER_ORDER: MemoryLayerKey[] = ['persona', 'project', 'session', 'unscoped']

const MEMORY_LAYER_META: Record<MemoryLayerKey, { label: string; description: string }> = {
  persona: {
    label: '人格层',
    description: '跨会话保留的偏好、语气与长期设定',
  },
  project: {
    label: '项目层',
    description: '只在对应项目或工作范围内生效的约束与背景',
  },
  session: {
    label: '会话层',
    description: '由一次具体对话沉淀的结论、事件与临时约定',
  },
  unscoped: {
    label: '未标注层',
    description: '旧数据未携带层级，按原始记录保留',
  },
}

function sourceKindLabel(kind: MemorySourceKind): string {
  if (kind === 'session') return '会话'
  if (kind === 'project') return '项目'
  if (kind === 'identifier') return '原始标识'
  return '未记录'
}

export function resolveMemorySource(
  source: string | undefined,
  sessions: readonly MemoryLedgerSourceSession[],
  projects: readonly MemoryLedgerSourceProject[],
): ResolvedMemorySource {
  const raw = source?.trim() ?? ''
  if (!raw) {
    return { kind: 'none', label: '未记录来源', raw, kindLabel: sourceKindLabel('none') }
  }

  const session = sessions.find((item) => item.session_id === raw)
  if (session) {
    return {
      kind: 'session',
      label: session.name?.trim() || raw,
      raw,
      kindLabel: sourceKindLabel('session'),
    }
  }

  const project = projects.find((item) => item.id === raw || item.title === raw)
  if (project) {
    return {
      kind: 'project',
      label: project.title.trim() || raw,
      raw,
      kindLabel: sourceKindLabel('project'),
    }
  }

  return {
    kind: 'identifier',
    label: raw,
    raw,
    kindLabel: sourceKindLabel('identifier'),
  }
}

function normalizedLayer(scope: MemoryLedgerFact['scope']): MemoryLayerKey {
  return scope === 'persona' || scope === 'project' || scope === 'session'
    ? scope
    : 'unscoped'
}

export function groupMemoryLedger(
  facts: readonly MemoryLedgerFact[],
  sessions: readonly MemoryLedgerSourceSession[],
  projects: readonly MemoryLedgerSourceProject[],
): MemoryLedgerSection[] {
  const grouped = new Map<MemoryLayerKey, MemoryLedgerEntry[]>()
  for (const fact of facts) {
    const layer = normalizedLayer(fact.scope)
    const entry: MemoryLedgerEntry = {
      ...fact,
      layer,
      sourceInfo: resolveMemorySource(fact.source, sessions, projects),
    }
    const entries = grouped.get(layer)
    if (entries) entries.push(entry)
    else grouped.set(layer, [entry])
  }

  return MEMORY_LAYER_ORDER
    .map((key) => ({
      key,
      ...MEMORY_LAYER_META[key],
      entries: grouped.get(key) ?? [],
    }))
    .filter((section) => section.entries.length > 0)
}

function compactUnknown(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function describeMemoryConflict(record: MemoryConflictRecord): {
  title: string
  detail: string
  facts: string[]
} {
  if (record.action === 'import') {
    const result = record.result ?? {}
    const mode = record.mode === 'replace' ? '覆盖导入' : '合并导入'
    return {
      title: mode,
      detail: `人格 ${Number(result.persona ?? 0)} 条 · 项目 ${Number(result.projects ?? 0)} 个 · 会话 ${Number(result.sessions ?? 0)} 个`,
      facts: [],
    }
  }

  if (record.action === 'resolve') {
    const ids = Array.isArray(record.ids)
      ? record.ids.filter((id): id is string => typeof id === 'string')
      : []
    const facts = ids.length > 0 ? [`候选 ID：${ids.join('、')}`] : []
    if (record.reason?.trim()) facts.push(`理由：${record.reason.trim()}`)
    return {
      title: '记忆裁决',
      detail: record.kept ? `保留 ${record.kept}` : '未记录保留项',
      facts,
    }
  }

  const known = new Set(['timestamp', 'action', 'mode', 'result', 'ids', 'kept', 'reason'])
  const facts = Object.entries(record)
    .filter(([key]) => !known.has(key))
    .map(([key, value]) => `${key}：${compactUnknown(value)}`)

  return {
    title: record.action?.trim() || '记录',
    detail: '后端记录了一个未分类操作',
    facts,
  }
}
