import type { ActivityRecord } from '@/types'

export const ACTIVITY_CATEGORY_LABELS: Record<string, string> = {
  turn: '对话',
  tool: '工具',
  plan: '计划',
  compression: '压缩',
  approval: '审批',
  memory: '记忆',
  system: '系统',
}

const EVENT_LABELS: Record<string, string> = {
  turn_start: '提问',
  turn_end: '回复',
  turn_cancelled: '已停止',
  model_fallback: '模型回退',
  approval_loop: '审批循环',
  error: '错误',
  tool_start: '开始调用',
  tool_end: '调用完成',
  tool_error: '调用失败',
  compact: '压缩上下文',
  startup: '服务启动',
  restart: '服务重启',
}

export type ActivityNodeStatus = 'start' | 'end' | 'error' | 'event'

export interface ActivityEpisodeNode {
  id: string
  category: string
  eventType: string
  label: string
  message: string
  timestamp: number
  endTimestamp: number
  level: string
  toolName: string
  callId: string
  status: ActivityNodeStatus
  durationMs: number | null
  records: ActivityRecord[]
}

export interface ActivityEpisode {
  id: string
  sessionId: string
  turnId: string
  title: string
  startedAt: number
  endedAt: number
  categories: string[]
  recordCount: number
  nodes: ActivityEpisodeNode[]
}

export interface ActivityEpisodeView {
  episodes: ActivityEpisode[]
  systemRecords: ActivityRecord[]
  unassignedRecords: ActivityRecord[]
}

export function activityCategoryLabel(category: string): string {
  return ACTIVITY_CATEGORY_LABELS[category] ?? (category || '活动')
}

export function activityEventLabel(record: Pick<ActivityRecord, 'event_type'>): string {
  return EVENT_LABELS[record.event_type] ?? record.event_type ?? '事件'
}

function payloadText(record: ActivityRecord, key: string): string {
  const value = record.payload?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

export function activityCallId(record: ActivityRecord): string {
  return payloadText(record, 'tool_call_id')
    || payloadText(record, 'call_id')
    || payloadText(record, 'toolCallId')
}

function recordTime(record: ActivityRecord): number {
  return Number.isFinite(record.timestamp) ? record.timestamp : 0
}

function orderedRecords(records: readonly ActivityRecord[]): ActivityRecord[] {
  return records
    .map((record, index) => ({ record, index }))
    .sort((a, b) => recordTime(a.record) - recordTime(b.record) || a.index - b.index)
    .map(({ record }) => record)
}

function recordKey(record: ActivityRecord, index: number): string {
  return `${record.timestamp}:${record.category}:${record.event_type}:${record.tool_name}:${index}`
}

function makeNode(record: ActivityRecord, index: number, status: ActivityNodeStatus): ActivityEpisodeNode {
  const isTool = record.category === 'tool'
  return {
    id: `activity-node:${recordKey(record, index)}`,
    category: record.category,
    eventType: record.event_type,
    label: isTool && record.tool_name ? record.tool_name : activityEventLabel(record),
    message: record.message || activityEventLabel(record),
    timestamp: recordTime(record),
    endTimestamp: recordTime(record),
    level: record.level || 'info',
    toolName: record.tool_name || '',
    callId: activityCallId(record),
    status,
    durationMs: null,
    records: [record],
  }
}

function closeToolNode(
  node: ActivityEpisodeNode,
  record: ActivityRecord,
  status: 'end' | 'error',
): void {
  node.status = status
  node.endTimestamp = recordTime(record)
  node.durationMs = Math.max(0, Math.round((node.endTimestamp - node.timestamp) * 1000))
  node.level = status === 'error' ? 'error' : record.level || node.level
  if (record.message && record.message !== node.message) node.message = record.message
  node.records.push(record)
}

function findOpenToolNode(
  record: ActivityRecord,
  openByCallId: Map<string, ActivityEpisodeNode>,
  openByTool: Map<string, ActivityEpisodeNode[]>,
): ActivityEpisodeNode | undefined {
  const callId = activityCallId(record)
  if (callId) {
    const exact = openByCallId.get(callId)
    if (exact) {
      openByCallId.delete(callId)
      const queue = openByTool.get(exact.toolName)
      const queueIndex = queue?.lastIndexOf(exact) ?? -1
      if (queue && queueIndex >= 0) queue.splice(queueIndex, 1)
      return exact
    }
  }
  const queue = openByTool.get(record.tool_name || '') ?? openByTool.get('')
  const node = queue?.pop()
  if (node?.callId) openByCallId.delete(node.callId)
  return node
}

function buildEpisode(sessionId: string, turnId: string, records: ActivityRecord[]): ActivityEpisode {
  const ordered = orderedRecords(records)
  const nodes: ActivityEpisodeNode[] = []
  const openByCallId = new Map<string, ActivityEpisodeNode>()
  const openByTool = new Map<string, ActivityEpisodeNode[]>()

  ordered.forEach((record, index) => {
    const isTool = record.category === 'tool'
    if (isTool && record.event_type === 'tool_start') {
      const node = makeNode(record, index, 'start')
      nodes.push(node)
      if (node.callId) openByCallId.set(node.callId, node)
      const queue = openByTool.get(node.toolName) ?? []
      queue.push(node)
      openByTool.set(node.toolName, queue)
      return
    }

    if (isTool && (record.event_type === 'tool_end' || record.event_type === 'tool_error')) {
      const status = record.event_type === 'tool_error' ? 'error' : 'end'
      const open = findOpenToolNode(record, openByCallId, openByTool)
      if (open) {
        closeToolNode(open, record, status)
      } else {
        nodes.push(makeNode(record, index, status))
      }
      return
    }

    nodes.push(makeNode(record, index, 'event'))
  })

  nodes.sort((a, b) => a.timestamp - b.timestamp)
  const startedAt = ordered[0] ? recordTime(ordered[0]) : 0
  const endedAt = ordered.length > 0 ? recordTime(ordered[ordered.length - 1]) : startedAt
  const title = ordered.find((record) => record.event_type === 'turn_start' && record.message)?.message
    || ordered.find((record) => record.message)?.message
    || `回合 ${turnId.slice(0, 8)}`
  const categories = [...new Set(ordered.map((record) => record.category).filter(Boolean))]

  return {
    id: `activity-episode:${sessionId}:${turnId}`,
    sessionId,
    turnId,
    title,
    startedAt,
    endedAt,
    categories,
    recordCount: ordered.length,
    nodes,
  }
}

export function buildActivityEpisodes(records: readonly ActivityRecord[]): ActivityEpisodeView {
  const systemRecords: ActivityRecord[] = []
  const unassignedRecords: ActivityRecord[] = []
  const episodes = new Map<string, { sessionId: string; turnId: string; records: ActivityRecord[] }>()

  for (const record of records) {
    if (record.category === 'system') {
      systemRecords.push(record)
      continue
    }
    if (!record.session_id || !record.turn_id) {
      unassignedRecords.push(record)
      continue
    }
    const key = `${record.session_id}\u0000${record.turn_id}`
    const existing = episodes.get(key)
    if (existing) existing.records.push(record)
    else episodes.set(key, {
      sessionId: record.session_id,
      turnId: record.turn_id,
      records: [record],
    })
  }

  const newestFirst = (a: ActivityRecord, b: ActivityRecord) => recordTime(b) - recordTime(a)

  return {
    episodes: [...episodes.values()]
      .map(({ sessionId, turnId, records: grouped }) => buildEpisode(sessionId, turnId, grouped))
      .sort((a, b) => b.endedAt - a.endedAt || a.turnId.localeCompare(b.turnId)),
    systemRecords: systemRecords.sort(newestFirst),
    unassignedRecords: unassignedRecords.sort(newestFirst),
  }
}

export function filterActivityEpisodes(
  view: ActivityEpisodeView,
  category: string,
): ActivityEpisodeView {
  if (category === 'all') return view

  const episodes = view.episodes
    .map((episode) => {
      const nodes = episode.nodes.filter((node) => node.category === category)
      if (nodes.length === 0) return null
      return {
        ...episode,
        nodes,
        categories: [category],
        recordCount: nodes.reduce((total, node) => total + node.records.length, 0),
      }
    })
    .filter((episode): episode is ActivityEpisode => episode !== null)

  return {
    episodes,
    systemRecords: category === 'system' ? view.systemRecords : [],
    unassignedRecords: view.unassignedRecords.filter((record) => record.category === category),
  }
}

export function countEpisodeNodes(view: ActivityEpisodeView): number {
  return view.episodes.reduce((total, episode) => total + episode.nodes.length, 0)
    + view.systemRecords.length
    + view.unassignedRecords.length
}

export function announceActivityRecord(record: ActivityRecord | undefined): string {
  if (!record) return ''
  const category = activityCategoryLabel(record.category)
  const message = record.message || activityEventLabel(record)
  const compact = message.replace(/\s+/g, ' ').trim()
  return `新增${category}活动：${compact.length > 72 ? `${compact.slice(0, 72)}…` : compact}`
}
