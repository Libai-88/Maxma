import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Info, List, RefreshCw, Trash2 } from 'lucide-react'
import { useActivityStore } from '@/stores/activity'
import type { ActivityStatsResponse } from '@/types'
import { cn } from '@/lib/utils'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { Disclosure, PageFrame, PageHeader } from '@/components/layout/PageFrame'

const CATEGORY_LABELS: Record<string, string> = {
  turn: '对话',
  tool: '工具',
  plan: '计划',
  compression: '压缩',
  approval: '审批',
  memory: '记忆',
  system: '系统',
}

const STATUS_LABELS: Record<string, string> = {
  connecting: '连接中',
  online: '实时',
  offline: '离线',
}

const STATUS_TITLES: Record<string, string> = {
  connecting: '正在与后端建立 SSE 推送连接，通常 1-2 秒内完成',
  online: '已通过 SSE 实时连接接收事件，事件发生时立即出现',
  offline: '实时连接未建立，正在通过每 5 秒定期轮询获取事件',
}

const INTRO_CATS: { cat: string; label: string; meaning: string; color: string }[] = [
  { cat: 'turn', label: '对话', meaning: 'AI 对话的一轮交互（用户提问 + AI 回复）', color: 'text-success' },
  { cat: 'tool', label: '工具', meaning: 'AI 调用了一个工具（如文件读写、MCP、搜索等）', color: 'text-link' },
  { cat: 'plan', label: '计划', meaning: 'AI 制定或更新了执行计划', color: '' },
  { cat: 'compression', label: '压缩', meaning: '上下文超长时被自动压缩以节省 Token', color: 'text-status-interrupted' },
  { cat: 'approval', label: '审批', meaning: 'AI 请求执行敏感操作，等待用户批准或已批准/拒绝', color: 'text-destructive' },
  { cat: 'memory', label: '记忆', meaning: 'AI 写入或更新了长期记忆（前往「记忆」页面查看）', color: '' },
  { cat: 'system', label: '系统', meaning: 'Maxma 自身的事件（启动、重启、配置变更等）', color: '' },
]

/** 运行时类型守卫：校验后端返回的 stats 结构是否符合 ActivityStatsResponse */
function isActivityStats(data: unknown): data is ActivityStatsResponse {
  if (!data || typeof data !== 'object') return false
  const d = data as Record<string, unknown>
  return (
    typeof d.total === 'number' &&
    typeof d.by_category === 'object' && d.by_category !== null &&
    typeof d.started_at === 'number' &&
    typeof d.uptime_seconds === 'number'
  )
}

function formatTime(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString('zh-CN', { hour12: false })
}

export default function ActivityView() {
  // 只订阅用到的字段：SSE 每来一条事件就换一次 records，整对象订阅会连无关字段一起重渲染。
  const activity = {
    lastEventAt: useActivityStore((s) => s.lastEventAt),
    stats: useActivityStore((s) => s.stats),
    records: useActivityStore((s) => s.records),
    connectionState: useActivityStore((s) => s.connectionState),
    clear: useActivityStore((s) => s.clear),
    fetchRecent: useActivityStore((s) => s.fetchRecent),
  }
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [recentPulse, setRecentPulse] = useState(false)

  useEffect(() => {
    const s = useActivityStore.getState()
    void s.fetchRecent(100)
    void s.fetchStats()
    s.startStream()
    return () => { useActivityStore.getState().stopStream() }
  }, [])

  useEffect(() => {
    if (!activity.lastEventAt) return
    setRecentPulse(true)
    const t = setTimeout(() => setRecentPulse(false), 2000)
    return () => clearTimeout(t)
  }, [activity.lastEventAt])

  const safeStats: ActivityStatsResponse = isActivityStats(activity.stats)
    ? activity.stats
    : { total: 0, by_category: {}, started_at: 0, uptime_seconds: 0 }
  const statsTotal = safeStats.total
  const statsByCategory = safeStats.by_category

  const records = categoryFilter === 'all'
    ? activity.records
    : activity.records.filter(r => r.category === categoryFilter)
  const displayRecords = [...records].reverse()
  const timeByTs = useMemo(
    () => new Map(activity.records.map((r) => [r.timestamp, formatTime(r.timestamp)])),
    [activity.records],
  )

  const statusLabel = STATUS_LABELS[activity.connectionState] ?? ''
  const statusTitle = STATUS_TITLES[activity.connectionState] ?? ''

  async function handleClear() {
    if (!(await confirmAction({ message: '确定清空当前活动记录吗？此操作不可撤销（不影响审计日志与已保存的会话）。', danger: true, confirmText: '清空' }))) return
    void activity.clear()
  }

  return (
    <PageFrame className="activity-frame">
      <PageHeader
        eyebrow="activity / live"
        title="活动中心"
        description="Maxma 每做一步都留了痕：对话轮次、调了哪个工具、计划与审批。想弄清刚才到底发生了什么，就从上往下翻。"
        actions={
          <>
            <span
              title={statusTitle}
              className={cn(
                'inline-flex items-center gap-1.5 font-mono text-micro text-muted-foreground',
                activity.connectionState === 'online' && 'text-success',
                activity.connectionState === 'connecting' && 'text-status-interrupted',
              )}
            >
              <span className={cn(
                'inline-block size-1.5 shrink-0 rounded-full',
                activity.connectionState === 'online' && 'bg-success',
                activity.connectionState === 'connecting' && 'bg-status-interrupted',
                activity.connectionState === 'offline' && 'border border-muted-foreground',
              )} />
              {statusLabel}
              {recentPulse && <span className="text-link">· 新事件</span>}
            </span>
            <Button variant="ghost" size="sm" onClick={() => void activity.fetchRecent(100)}>
              <RefreshCw /> 刷新
            </Button>
            <Button variant="ghost" size="sm" className="text-destructive" onClick={() => void handleClear()}>
              <Trash2 /> 清空
            </Button>
          </>
        }
      />

      <div className="activity-toolbar">
        <div className="activity-filters" role="group" aria-label="按类别筛选活动">
          <button type="button" className={cn('activity-filter', categoryFilter === 'all' && 'is-active')} onClick={() => setCategoryFilter('all')}>
            全部 <span>{statsTotal}</span>
          </button>
          {Object.entries(statsByCategory).map(([cat, count]) => (
            <button key={cat} type="button" className={cn('activity-filter', categoryFilter === cat && 'is-active')} onClick={() => setCategoryFilter(cat)}>
              {CATEGORY_LABELS[cat] ?? cat} <span>{count}</span>
            </button>
          ))}
        </div>
        <span className="nd-meta">{displayRecords.length} / {activity.records.length} 条</span>
      </div>

      {/* 读屏器只播报最新一条，不再把整块列表当变更念一遍。 */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {displayRecords[0] ? `${CATEGORY_LABELS[displayRecords[0].category] ?? displayRecords[0].category}：${displayRecords[0].message}` : ''}
      </div>

      <div className={cn('activity-log', displayRecords.length < 12 && 'is-short')} aria-label="活动记录">
        {displayRecords.map((record, index) => (
          <div
            key={`${record.timestamp}-${record.event_type}-${record.session_id || record.turn_id || ''}-${index}`}
            className={cn(
              'activity-row',
              record.level === 'warn' && 'is-warn',
              record.level === 'error' && 'is-error',
            )}
          >
            <div className="activity-time">{timeByTs.get(record.timestamp) ?? formatTime(record.timestamp)}</div>
            <div className={cn(
              'activity-category',
              record.category === 'tool' && 'text-link',
              record.category === 'turn' && 'text-success',
              record.category === 'compression' && 'text-status-interrupted',
              record.category === 'approval' && 'text-destructive',
            )}>
              {CATEGORY_LABELS[record.category] ?? record.category}
            </div>
            <div className="activity-copy">
              <span className="activity-message" title={record.message}>{record.message}</span>
              {(record.tool_name || record.session_id) && (
                <span className="activity-meta">
                  {record.tool_name ? <span>{record.tool_name}</span> : null}
                  {record.session_id ? <span>{record.session_id.slice(0, 8)}</span> : null}
                </span>
              )}
            </div>
          </div>
        ))}
        {displayRecords.length > 0 && (
          <div className="activity-tail" aria-hidden="true">
            <span className="activity-tail-dot" />
            <span>已到达当前末尾</span>
            <span>{displayRecords.length} 条 · 新事件会自动追加</span>
          </div>
        )}
        {activity.records.length === 0 && (
          <div className="activity-empty">
            <div className="activity-empty-icon">
              {activity.connectionState === 'connecting' ? <Info className="size-4" /> : <List className="size-4" />}
            </div>
            <div>
              <p className="activity-empty-title">
                {activity.connectionState === 'connecting' ? '正在建立实时连接' : '还没有活动记录'}
              </p>
              <p className="activity-empty-copy">
                {activity.connectionState === 'connecting'
                  ? '首次进入页面时会与后端建立 SSE 推送，通常 1–2 秒内完成。'
                  : '开始一段对话或让 AI 执行任务后，内部活动会实时出现在这里。'}
              </p>
              {activity.connectionState !== 'connecting' && (
                <Link to="/" className="activity-empty-link">返回对话 →</Link>
              )}
            </div>
          </div>
        )}
      </div>

      <Disclosure title="事件类型与连接状态" summary="7 类事件；实时 / 连接中 / 离线三种状态的含义" className="mt-4 shrink-0">
        <p className="mb-3 max-w-[72ch] text-meta leading-relaxed text-muted-foreground">
          活动中心聚合运行时事件：时间、类别、消息，以及（若涉及）工具名与会话 ID。顶部状态从「连接中」进入「实时」；断线后会退回每 5 秒轮询。
        </p>
        <div className="activity-legend">
          {INTRO_CATS.map(c => (
            <div key={c.cat} className="activity-legend-row">
              <span className={cn('activity-legend-name', c.color)}>{c.label}</span>
              <span>{c.meaning}</span>
            </div>
          ))}
        </div>
      </Disclosure>
    </PageFrame>
  )
}
