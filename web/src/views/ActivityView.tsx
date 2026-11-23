import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Info, List } from 'lucide-react'
import { useActivityStore } from '@/stores/activity'
import type { ActivityStatsResponse } from '@/types'
import { cn } from '@/lib/utils'
import { confirmAction } from '@/components/common/ConfirmDialog'

const CATEGORY_LABELS: Record<string, string> = {
  turn: 'Turn',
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
  { cat: 'turn', label: 'Turn', meaning: 'AI 对话的一轮交互（用户提问 + AI 回复）', color: 'text-success' },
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
  const activity = useActivityStore()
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

  const statusLabel = STATUS_LABELS[activity.connectionState] ?? ''
  const statusTitle = STATUS_TITLES[activity.connectionState] ?? ''

  async function handleClear() {
    if (!(await confirmAction({ message: '确定清空当前活动记录吗？此操作不可撤销（不影响审计日志与已保存的会话）。', danger: true, confirmText: '清空' }))) return
    void activity.clear()
  }

  return (
    <div className="mx-auto flex h-full max-w-[1120px] flex-col overflow-hidden px-6 py-5">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-4 border-b border-[var(--nd-rule-strong)] pb-4">
        <div className="min-w-0 flex-1">
          <span className="nd-eyebrow">activity / live</span>
          <h1 className="nd-title mt-1.5 text-foreground">活动中心</h1>
          <p className="mt-2 max-w-[68ch] text-body leading-relaxed text-muted-foreground">实时查看 Maxma 内部发生的事件——AI 对话轮次、工具调用、计划、审批等都会在这里出现。</p>
        </div>
        <div className="flex items-center gap-3">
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
          <button onClick={() => void activity.fetchRecent(100)} className="border-b border-[var(--nd-rule)] pb-2 text-micro text-muted-foreground transition-colors duration-fast ease-standard hover:border-brand hover:text-foreground">刷新</button>
          <button onClick={handleClear} className="text-micro text-destructive underline-offset-2 hover:underline">清空</button>
        </div>
      </header>

      <details open className="mb-4 border-y border-[var(--nd-rule)]">
        <summary className="cursor-pointer select-none py-2.5 text-ui font-medium text-foreground">这是什么页面？事件类别含义说明</summary>
        <div className="pb-3 text-caption leading-relaxed text-muted-foreground">
          <p className="mb-2 max-w-[68ch]">活动中心聚合了 Maxma 运行时的所有内部事件，便于排查问题或了解 AI 实际做了什么。每条记录显示：时间、类别、消息内容、（若涉及）工具名与会话 ID。</p>
          <div className="mb-2 flex flex-col border-t border-[var(--nd-rule)]">
            {INTRO_CATS.map(c => (
              <div key={c.cat} className="flex items-center gap-2 border-b border-[var(--nd-rule)] py-1.5">
                <span className={cn('w-16 shrink-0 font-mono text-micro text-muted-foreground', c.color)}>{c.label}</span>
                <span>{c.meaning}</span>
              </div>
            ))}
          </div>
          <p>
            右上角状态有三种：<strong className="text-foreground">连接中</strong>（正在建立 SSE 推送）→ <strong className="text-foreground">实时</strong>（事件发生时立即出现）→ <strong className="text-foreground">离线</strong>（连接断开，每 5 秒轮询一次）。
          </p>
        </div>
      </details>

      {statsTotal > 0 && (
        <div className="mb-4 flex flex-wrap gap-x-8 gap-y-2 border-y border-[var(--nd-rule)] py-3">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-xl tabular-nums text-link">{statsTotal}</span>
            <span className="text-micro text-muted-foreground">总事件</span>
          </div>
          {Object.entries(statsByCategory).map(([cat, count]) => (
            <div key={cat} className="flex items-baseline gap-2">
              <span className="font-mono text-xl tabular-nums text-link">{count}</span>
              <span className="text-micro text-muted-foreground">{CATEGORY_LABELS[cat] ?? cat}</span>
            </div>
          ))}
        </div>
      )}

      <div className="mb-2.5">
        <select
          value={categoryFilter}
          onChange={e => setCategoryFilter(e.target.value)}
          aria-label="按类别筛选活动"
          className="border-0 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper-sunken)] px-0 py-2 text-ui text-foreground outline-none focus:border-brand"
        >
          <option value="all">全部类别</option>
          {Object.entries(statsByCategory).map(([cat, count]) => (
            <option key={cat} value={cat}>{CATEGORY_LABELS[cat] ?? cat} ({count})</option>
          ))}
        </select>
      </div>

      <div className="flex-1 overflow-y-auto border-y border-[var(--nd-rule)] scrollbar-thin">
        {displayRecords.map(record => (
          <div
            key={`${record.timestamp}-${record.event_type}-${record.session_id || record.turn_id || ''}`}
            className={cn(
              'flex items-center gap-3 border-b border-[var(--nd-rule)] px-1 py-2.5 text-ui last:border-b-0',
              record.level === 'warn' && 'bg-foreground/[0.03]',
              record.level === 'error' && 'border-l-2 border-l-destructive bg-destructive/5',
            )}
          >
            <div className="whitespace-nowrap font-mono text-micro text-muted-foreground">{formatTime(record.timestamp)}</div>
            <div className={cn(
              'w-14 shrink-0 whitespace-nowrap font-mono text-micro text-muted-foreground',
              record.category === 'tool' && 'text-link',
              record.category === 'turn' && 'text-success',
              record.category === 'compression' && 'text-status-interrupted',
              record.category === 'approval' && 'text-destructive',
            )}>
              {CATEGORY_LABELS[record.category] ?? record.category}
            </div>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className="truncate text-foreground">{record.message}</span>
              {record.tool_name && <span className="border-b border-[var(--nd-rule)] px-2 py-1.5 font-mono text-micro text-muted-foreground">{record.tool_name}</span>}
              {record.session_id && <span className="font-mono text-micro text-muted-foreground">{record.session_id.slice(0, 8)}</span>}
            </div>
          </div>
        ))}
        {activity.records.length === 0 && (
          <div className="py-8">
            <div className="flex items-center gap-2 border-b border-[var(--nd-rule)] pb-2 font-mono text-micro text-muted-foreground">
              {activity.connectionState === 'connecting' ? <Info className="size-3.5" /> : <List className="size-3.5" />}
              {activity.connectionState === 'connecting' ? '正在建立实时连接' : '暂无活动记录'}
            </div>
            <div className="mt-4 max-w-[52ch] text-caption leading-relaxed text-muted-foreground">
              {activity.connectionState === 'connecting' ? (
                <>首次进入页面时正在与后端建立 SSE 推送连接，通常 1-2 秒内完成。连接成功后，AI 的内部活动会实时出现在这里。</>
              ) : (
                <>开始一段对话或让 AI 执行任务后，这里会实时显示 AI 的内部活动。<Link to="/" className="ml-1 font-semibold text-link hover:underline">→ 返回对话</Link></>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
