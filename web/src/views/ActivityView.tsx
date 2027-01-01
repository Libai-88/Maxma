import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { History, Info, List, RefreshCw, Trash2 } from 'lucide-react'
import { useActivityStore } from '@/stores/activity'
import type { ActivityRecord, ActivityStatsResponse } from '@/types'
import { cn } from '@/lib/utils'
import { formatTime } from '@/lib/datetime'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { StatusDot } from '@/components/ui/status-dot'
import { Button } from '@/components/ui/button'
import { Disclosure, PageFrame, PageHeader } from '@/components/layout/PageFrame'
import {
  ACTIVITY_CATEGORY_LABELS,
  activityCallId,
  activityCategoryLabel,
  activityEventLabel,
  announceActivityRecord,
  buildActivityEpisodes,
  countEpisodeNodes,
  filterActivityEpisodes,
  type ActivityEpisodeNode,
} from '@/lib/activityEpisodes'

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
  { cat: 'turn', label: '对话', meaning: '一轮交互的起点、终止与错误', color: 'text-success' },
  { cat: 'tool', label: '工具', meaning: '工具调用的开始、完成与失败，按调用 ID 合并', color: 'text-link' },
  { cat: 'plan', label: '计划', meaning: 'AI 制定或更新了执行计划', color: '' },
  { cat: 'compression', label: '压缩', meaning: '上下文超长时的压缩记录', color: 'text-status-interrupted' },
  { cat: 'approval', label: '审批', meaning: '需要用户确认或已经裁决的操作', color: 'text-destructive' },
  { cat: 'memory', label: '记忆', meaning: '长期记忆的写入与更新事件', color: '' },
  { cat: 'system', label: '系统', meaning: 'Maxma 自身的启动、重启等事件，单列在系统车道', color: '' },
]

function isActivityStats(data: unknown): data is ActivityStatsResponse {
  if (!data || typeof data !== 'object') return false
  const value = data as Record<string, unknown>
  return (
    typeof value.total === 'number'
    && typeof value.by_category === 'object'
    && value.by_category !== null
    && typeof value.started_at === 'number'
    && typeof value.uptime_seconds === 'number'
  )
}

function shortId(id: string): string {
  return id ? id.slice(0, 8) : '—'
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)}s`
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`
}

function nodeStatusLabel(node: ActivityEpisodeNode): string {
  if (node.status === 'error') return '失败'
  if (node.status === 'start') return '开始'
  if (node.status === 'end') return '完成'
  return activityEventLabel({ event_type: node.eventType })
}

function fallbackCategoryCounts(records: readonly ActivityRecord[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const record of records) {
    if (!record.category) continue
    counts[record.category] = (counts[record.category] ?? 0) + 1
  }
  return counts
}

export default function ActivityView() {
  const activity = {
    lastEventAt: useActivityStore((state) => state.lastEventAt),
    stats: useActivityStore((state) => state.stats),
    records: useActivityStore((state) => state.records),
    connectionState: useActivityStore((state) => state.connectionState),
    clear: useActivityStore((state) => state.clear),
    fetchRecent: useActivityStore((state) => state.fetchRecent),
    loadError: useActivityStore((state) => state.loadError),
    historyError: useActivityStore((state) => state.historyError),
    hasMoreHistory: useActivityStore((state) => state.hasMoreHistory),
    loadingHistory: useActivityStore((state) => state.loadingHistory),
    loadOlderHistory: useActivityStore((state) => state.loadOlderHistory),
  }
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [recentPulse, setRecentPulse] = useState(false)

  useEffect(() => {
    const store = useActivityStore.getState()
    void store.fetchRecent(100)
    void store.fetchStats()
    store.startStream()
    return () => {
      useActivityStore.getState().stopStream()
    }
  }, [])

  useEffect(() => {
    if (!activity.lastEventAt) return
    setRecentPulse(true)
    const timer = window.setTimeout(() => setRecentPulse(false), 2000)
    return () => window.clearTimeout(timer)
  }, [activity.lastEventAt])

  const fallbackCounts = useMemo(
    () => fallbackCategoryCounts(activity.records),
    [activity.records],
  )
  const safeStats: ActivityStatsResponse = isActivityStats(activity.stats)
    ? activity.stats
    : {
        total: activity.records.length,
        by_category: fallbackCounts,
        started_at: 0,
        uptime_seconds: 0,
      }
  const filterCounts = Object.keys(safeStats.by_category).length > 0
    ? safeStats.by_category
    : fallbackCounts
  const statsTotal = safeStats.total || activity.records.length

  const episodeView = useMemo(
    () => buildActivityEpisodes(activity.records),
    [activity.records],
  )
  const visibleView = useMemo(
    () => filterActivityEpisodes(episodeView, categoryFilter),
    [categoryFilter, episodeView],
  )
  const visibleSteps = countEpisodeNodes(visibleView)
  const visibleFragments = visibleView.episodes.length
    + (visibleView.systemRecords.length > 0 ? 1 : 0)
    + (visibleView.unassignedRecords.length > 0 ? 1 : 0)

  const latestRecord = activity.lastEventAt ? activity.records.at(-1) : undefined
  const liveAnnouncement = announceActivityRecord(latestRecord)
  const statusLabel = STATUS_LABELS[activity.connectionState] ?? ''
  const statusTitle = STATUS_TITLES[activity.connectionState] ?? ''

  const handleClear = async () => {
    if (!(await confirmAction({
      message: '确定清空当前活动记录吗？此操作不可撤销（不影响审计日志与已保存的会话）。',
      danger: true,
      confirmText: '清空',
    }))) return
    void activity.clear()
  }

  return (
    <PageFrame className="activity-frame">
      <PageHeader
        title="活动中心"
        description="想知道刚才发生了什么？按对话往回看，哪一步花了多久、在哪儿卡住，都在这里。"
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
              <StatusDot
                tone={activity.connectionState === 'online' ? 'success' : activity.connectionState === 'connecting' ? 'warning' : 'muted'}
                pulse={activity.connectionState === 'connecting'}
              />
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
          <button
            type="button"
            aria-pressed={categoryFilter === 'all'}
            className={cn('activity-filter', categoryFilter === 'all' && 'is-active')}
            onClick={() => setCategoryFilter('all')}
          >
            全部 <span>{statsTotal}</span>
          </button>
          {Object.entries(filterCounts).filter(([, count]) => count > 0).map(([cat, count]) => (
            <button
              key={cat}
              type="button"
              aria-pressed={categoryFilter === cat}
              className={cn('activity-filter', categoryFilter === cat && 'is-active')}
              onClick={() => setCategoryFilter(cat)}
            >
              {ACTIVITY_CATEGORY_LABELS[cat] ?? cat} <span>{count}</span>
            </button>
          ))}
        </div>
        <span className="nd-meta">
          {visibleFragments} 个片段 · {visibleSteps} 个步骤
        </span>
      </div>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      <div className={cn('activity-causal', activity.records.length === 0 && 'is-empty')} aria-label="活动因果片段">
        {activity.records.length > 0 && visibleSteps === 0 && (
          <div className="activity-filter-empty">
            <span className="nd-eyebrow">当前筛选</span>
            <p>这个类别暂时没有事件。切换到“全部”查看完整因果链。</p>
          </div>
        )}

        {visibleView.episodes.length > 0 && (
          <div className="activity-episode-list">
            {visibleView.episodes.map((episode, index) => (
              <article key={episode.id} className="activity-episode">
                <header className="activity-episode__head">
                  <span className="activity-episode__ordinal">{String(index + 1).padStart(2, '0')}</span>
                  <div className="activity-episode__copy">
                    <div className="activity-episode__meta">
                      <time dateTime={new Date(episode.startedAt * 1000).toISOString()}>
                        {formatTime(episode.startedAt * 1000)}
                      </time>
                      <span>会话 {shortId(episode.sessionId)}</span>
                      <span>回合 {shortId(episode.turnId)}</span>
                    </div>
                    <h2 title={episode.title}>{episode.title}</h2>
                  </div>
                  <span className="activity-episode__count">{episode.nodes.length} 步</span>
                </header>

                <ol className="activity-spine">
                  {episode.nodes.map((node) => (
                    <li
                      key={node.id}
                      className="activity-step"
                      data-status={node.status}
                      data-level={node.level}
                    >
                      <div className="activity-step__rail" aria-hidden>
                        <span className="activity-step__dot" />
                        <span className="activity-step__line" />
                      </div>
                      <div className="activity-step__body">
                        <div className="activity-step__head">
                          <span className="activity-step__category">{activityCategoryLabel(node.category)}</span>
                          <strong>{node.label}</strong>
                          <span className="activity-step__badge" data-status={node.status}>{nodeStatusLabel(node)}</span>
                          {node.durationMs != null && (
                            <span className="activity-step__duration">{formatDuration(node.durationMs)}</span>
                          )}
                          <time dateTime={new Date(node.timestamp * 1000).toISOString()}>
                            {formatTime(node.timestamp * 1000)}
                          </time>
                        </div>
                        <p>{node.message}</p>
                        {(node.callId || node.records.length > 1) && (
                          <div className="activity-step__meta">
                            {node.callId ? <span>调用 {shortId(node.callId)}</span> : null}
                            {node.records.length > 1 ? <span>合并 {node.records.length} 条事件</span> : null}
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              </article>
            ))}
          </div>
        )}

        {visibleView.systemRecords.length > 0 && (
          <section className="activity-lane" aria-labelledby="activity-system-lane">
            <header className="activity-lane__head">
              <div>
                <span className="nd-eyebrow">独立车道</span>
                <h2 id="activity-system-lane">系统事件</h2>
              </div>
              <span>{visibleView.systemRecords.length} 条</span>
            </header>
            <div className="activity-lane__list">
              {visibleView.systemRecords.map((record, index) => (
                <div key={`${record.timestamp}-${record.event_type}-system-${index}`} className="activity-lane-row">
                  <time>{formatTime(record.timestamp * 1000)}</time>
                  <span className="activity-lane-row__label">{activityEventLabel(record)}</span>
                  <p>{record.message}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {visibleView.unassignedRecords.length > 0 && (
          <section className="activity-lane activity-lane--loose" aria-labelledby="activity-unassigned-lane">
            <header className="activity-lane__head">
              <div>
                <span className="nd-eyebrow">旧记录与缺少关联字段</span>
                <h2 id="activity-unassigned-lane">未归属事件</h2>
              </div>
              <span>{visibleView.unassignedRecords.length} 条</span>
            </header>
            <div className="activity-lane__list">
              {visibleView.unassignedRecords.map((record, index) => (
                <div key={`${record.timestamp}-${record.event_type}-loose-${index}`} className="activity-lane-row">
                  <time>{formatTime(record.timestamp * 1000)}</time>
                  <span className="activity-lane-row__label">
                    {activityCategoryLabel(record.category)} · {activityEventLabel(record)}
                  </span>
                  <p>{record.message || '未记录消息'}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {activity.records.length > 0 && activity.loadError && (
          <div className="activity-history-error" role="alert">
            <span>活动记录操作失败：{activity.loadError}</span>
            <Button variant="ghost" size="sm" onClick={() => void activity.fetchRecent()}>
              <RefreshCw />
              重试
            </Button>
          </div>
        )}

        {activity.records.length > 0 && (
          <div className="activity-history-more">
            {activity.historyError ? (
              <div className="activity-history-error" role="alert">
                <span>加载更早的记录失败：{activity.historyError}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={activity.loadingHistory}
                  onClick={() => void activity.loadOlderHistory()}
                >
                  <RefreshCw />
                  重试
                </Button>
              </div>
            ) : activity.hasMoreHistory ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={activity.loadingHistory}
                onClick={() => void activity.loadOlderHistory()}
              >
                <History />
                {activity.loadingHistory ? '加载中…' : '加载更早的记录'}
              </Button>
            ) : (
              <span className="text-meta text-muted-foreground">已经到最早的一条了</span>
            )}
          </div>
        )}

        {activity.records.length === 0 && (
          <div className="activity-empty">
            <div className="activity-empty-icon">
              {activity.connectionState === 'connecting' ? <Info className="size-4" /> : <List className="size-4" />}
            </div>
            <div>
              <p className="activity-empty-title">
                {activity.connectionState === 'connecting'
                  ? '正在建立实时连接'
                  : activity.loadError ? '刚才没读到活动记录' : '还没有活动记录'}
              </p>
              <p className="activity-empty-copy">
                {activity.connectionState === 'connecting'
                  ? '首次进入页面时会与后端建立 SSE 推送，通常 1–2 秒内完成。'
                  : activity.loadError
                    ? `${activity.loadError}。点下方重试；若持续失败，请检查后端是否在运行。`
                    : '开始一段对话或让 AI 执行任务后，同一回合的步骤会在这里聚成一条因果链。'}
              </p>
              {activity.connectionState !== 'connecting' && activity.loadError && (
                <button
                  type="button"
                  className="activity-empty-link"
                  onClick={() => void activity.fetchRecent()}
                >
                  重试 →
                </button>
              )}
              {activity.connectionState !== 'connecting' && !activity.loadError && (
                <Link to="/" className="activity-empty-link">返回对话 →</Link>
              )}
            </div>
          </div>
        )}
      </div>

      <Disclosure
        title={`原始事件（${activity.records.length}）`}
        summary="保留后端字段原文；需要核对事件关联或排查旧记录时再展开"
        className="mt-4 shrink-0"
      >
        {activity.records.length === 0 ? (
          <p className="text-meta text-muted-foreground">当前缓冲区没有原始事件。</p>
        ) : (
          <div className="activity-raw-list">
            {[...activity.records].reverse().map((record, index) => {
              const callId = activityCallId(record)
              return (
                <div key={`${record.timestamp}-${record.event_type}-raw-${index}`} className="activity-raw-row">
                  <div className="activity-raw-row__head">
                    <time>{formatTime(record.timestamp * 1000)}</time>
                    <span>{record.category}</span>
                    <span>{record.event_type}</span>
                    {record.tool_name ? <span>{record.tool_name}</span> : null}
                  </div>
                  <p>{record.message || '未记录消息'}</p>
                  <div className="activity-raw-row__meta">
                    {record.session_id ? <span>session {shortId(record.session_id)}</span> : null}
                    {record.turn_id ? <span>turn {shortId(record.turn_id)}</span> : null}
                    {callId ? <span>call {shortId(callId)}</span> : null}
                    {record.level && record.level !== 'info' ? <span>{record.level}</span> : null}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Disclosure>

      <Disclosure title="事件类型与连接状态" summary="7 类事件；实时、连接中、离线三种状态的含义" className="mt-3 shrink-0">
        <p className="mb-3 max-w-[72ch] text-meta leading-relaxed text-muted-foreground">
          同一 <code>session_id + turn_id</code> 归为一个回合；工具开始与结束按调用 ID 合并，旧记录缺少调用 ID 时按同回合的工具名配对。
        </p>
        <div className="activity-legend">
          {INTRO_CATS.map((item) => (
            <div key={item.cat} className="activity-legend-row">
              <span className={cn('activity-legend-name', item.color)}>{item.label}</span>
              <span>{item.meaning}</span>
            </div>
          ))}
        </div>
      </Disclosure>
    </PageFrame>
  )
}
