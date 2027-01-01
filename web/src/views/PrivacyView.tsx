import { useEffect, useState } from 'react'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { Disclosure, PageFrame, PageHeader, PageSection } from '@/components/layout/PageFrame'
import type { AuditLogRecord, AuditLogStats } from '@/types'
import { useSessionStore } from '@/stores/session'
import { useChatStore } from '@/stores/chat'
import { createLogger } from '@/utils/logger'
import { formatDate } from '@/lib/datetime'

const log = createLogger('PrivacyView')

interface StorageItem {
  label: string
  path: string
}

const storageItems: StorageItem[] = [
  { label: '长期记忆', path: 'config/personas/memory.yaml' },
  { label: '对话历史', path: 'api/data/const-sessions/' },
  { label: '提供商配置', path: 'api/data/providers.yaml' },
  { label: 'MCP 配置', path: 'api/data/mcp_servers.yaml' },
  { label: '环境变量', path: '.env' },
  { label: '拒止锚配置', path: 'api/data/maxma_blocker.yaml' },
  { label: '审计日志', path: 'logs/audit.jsonl' },
  { label: '上传文件', path: 'uploads/' },
]

const emptyStats: AuditLogStats = { total: 0, by_type: {}, by_status: {}, top_targets: [] }

const AUDIT_TYPE_LABELS: Record<string, string> = {
  api_call: 'API 调用',
  file_access: '文件访问',
  config_change: '配置变更',
  session: '会话',
  tool: '工具调用',
  auth: '认证',
}

const AUDIT_STATUS_LABELS: Record<string, string> = {
  ok: '成功',
  success: '成功',
  allowed: '已允许',
  denied: '已拒绝',
  blocked: '已阻止',
  error: '失败',
  failed: '失败',
}

function auditTypeLabel(type: string): string {
  return AUDIT_TYPE_LABELS[type] ?? type
}

function auditStatusLabel(status: string): string {
  return AUDIT_STATUS_LABELS[status] ?? status
}

function isOmpDisabledError(msg: string): boolean {
  return /404/.test(msg) && /OMP replaces/i.test(msg)
}

export default function PrivacyView() {
  const [auditStats, setAuditStats] = useState<AuditLogStats>(emptyStats)
  const [statsLoading, setStatsLoading] = useState(false)
  const [logFilter, setLogFilter] = useState('')
  const [auditLog, setAuditLog] = useState<AuditLogRecord[]>([])
  const [logLoading, setLogLoading] = useState(false)
  const [logError, setLogError] = useState('')
  const [actionLoading, setActionLoading] = useState(false)
  const [actionMessage, setActionMessage] = useState('')
  const [actionMessageType, setActionMessageType] = useState<'ok' | 'error'>('ok')
  const [disabled, setDisabled] = useState(false)
  const [disabledReason, setDisabledReason] = useState('')

  const refreshSessions = useSessionStore((s) => s.refreshSessions)
  const disconnectChannel = useChatStore((s) => s.disconnectChannel)
  const removeTurnsFromStorage = useChatStore((s) => s.removeTurnsFromStorage)

  async function loadStats() {
    if (disabled) return
    setStatsLoading(true)
    try {
      const res = await api.getAuditStats()
      setAuditStats(res.stats)
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      if (isOmpDisabledError(msg)) {
        setDisabled(true)
        setDisabledReason(msg)
      } else {
        log.debug('Failed to load audit stats:', e)
      }
    } finally {
      setStatsLoading(false)
    }
  }

  async function loadAuditLog() {
    if (disabled) return
    setLogLoading(true)
    try {
      const params = logFilter ? `?event_type=${logFilter}&limit=50` : '?limit=50'
      const res = await api.getAuditLog(params)
      setAuditLog(res.records)
      setLogError('')
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      if (isOmpDisabledError(msg)) {
        setDisabled(true)
        setDisabledReason(msg)
      } else {
        log.debug('Failed to load audit log:', e)
        setLogError(msg.slice(0, 200) || '读取审计日志失败')
      }
    } finally {
      setLogLoading(false)
    }
  }

  async function clearHistory() {
    const ok = await confirmAction({ title: '清除对话历史', message: '确定清除所有对话历史？此操作不可恢复。', confirmText: '清除', danger: true })
    if (!ok) return
    setActionLoading(true)
    setActionMessage('')
    try {
      const { sessions } = await api.listSessions()
      let succeeded = 0
      let failed = 0
      for (const s of sessions || []) {
        try {
          // 修复 GHOST-SESSION-001：走标准删除流程（断开 WS + 删缓存 + 刷新列表）。
          disconnectChannel(s.session_id)
          removeTurnsFromStorage(s.session_id)
          await api.deleteSession(s.session_id)
          succeeded++
        } catch (e: unknown) {
          failed++
          log.warn('[PrivacyView] 删除会话失败:', e instanceof Error ? e.message : String(e))
        }
      }
      await refreshSessions().catch(() => {})
      if (failed === 0) {
        setActionMessage(`已清除 ${succeeded} 个会话`)
        setActionMessageType('ok')
      } else if (succeeded === 0) {
        setActionMessage(`清除失败（${failed} 个会话）`)
        setActionMessageType('error')
      } else {
        setActionMessage(`部分完成：已清除 ${succeeded} 个会话，${failed} 个失败`)
        setActionMessageType('error')
      }
    } catch (e: unknown) {
      setActionMessage('清除失败: ' + (e instanceof Error ? e.message : String(e)))
      setActionMessageType('error')
    } finally {
      setActionLoading(false)
    }
  }

  async function clearAuditLog() {
    const ok = await confirmAction({ title: '清除审计日志', message: '确定清除所有审计日志？', confirmText: '清除', danger: true })
    if (!ok) return
    setActionLoading(true)
    setActionMessage('')
    try {
      const res = await api.clearAuditLog()
      setActionMessage(`已清除 ${res.deleted} 条审计记录`)
      setActionMessageType('ok')
      await loadStats()
      await loadAuditLog()
    } catch (e: unknown) {
      setActionMessage('清除失败: ' + (e instanceof Error ? e.message : String(e)))
      setActionMessageType('error')
    } finally {
      setActionLoading(false)
    }
  }

  async function encryptKeys() {
    setActionLoading(true)
    setActionMessage('')
    try {
      const res = await api.encryptApiKeys()
      setActionMessage(`已加密 ${res.encrypted} 个 API 密钥`)
      setActionMessageType('ok')
    } catch (e: unknown) {
      setActionMessage('加密失败: ' + (e instanceof Error ? e.message : String(e)))
      setActionMessageType('error')
    } finally {
      setActionLoading(false)
    }
  }

  useEffect(() => {
    void loadStats()
    void loadAuditLog()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <PageFrame>
      <PageHeader
        title="隐私仪表盘"
        description="文件存在哪、发过哪些请求、哪些数据可以清理，都能在这儿查。"
        actions={<span className="nd-meta">本地优先 · 不上传云端</span>}
      />

      {disabled && (
        <div className="mb-6 border-l-2 border-destructive py-2 pl-3 text-ui leading-relaxed text-foreground">
          <div className="mb-1 font-medium text-destructive">审计日志功能在 OMP 模式下不可用</div>
          <div className="text-meta text-muted-foreground">
            后端已切换到 OMP（oh-my-pi）架构，审计日志子系统被移除。隐私仪表盘的审计统计与日志区域已隐藏。
            数据存储位置与数据管理仍可用，请直接查看下方区域。
          </div>
          {disabledReason && (
            <div title={disabledReason} className="mt-2 truncate font-mono text-micro text-muted-foreground">
              后端响应：{disabledReason}
            </div>
          )}
        </div>
      )}

      <PageSection
        title="数据存储位置"
        description="Maxma 采用本地优先架构——所有数据都保存在你自己的机器上，不会上传到任何云端。"
        actions={<span className="nd-meta">{storageItems.length} 处本地数据</span>}
      >
        <div className="privacy-storage-grid">
          {storageItems.map((item, index) => (
            <div key={item.label} className="privacy-storage-item">
              <span className="privacy-storage-index">{String(index + 1).padStart(2, '0')}</span>
              <div className="min-w-0">
                <div className="privacy-storage-label">{item.label}</div>
                <div className="privacy-storage-path" title={item.path}>{item.path}</div>
              </div>
            </div>
          ))}
        </div>
      </PageSection>

      {!disabled && (
        <PageSection
          title="网络活动"
          description="先看各类请求一共发生了多少次。想逐条核对，就打开最近的审计日志。"
          actions={<span className="nd-meta">{statsLoading ? '读取中…' : `${auditStats.total} 条记录`}</span>}
        >
          {auditStats.total === 0 ? (
            <p className="privacy-empty">暂无审计记录。发生 API 调用、文件访问或配置变更后，这里会开始累计。</p>
          ) : (
            <>
              <div className="privacy-metric-strip">
                <div>
                  <span className="privacy-metric-value">{auditStats.total}</span>
                  <span className="privacy-metric-label">总请求数</span>
                </div>
                {Object.entries(auditStats.by_type).slice(0, 5).map(([type, count]) => (
                  <div key={type}>
                    <span className="privacy-metric-value">{count}</span>
                    <span className="privacy-metric-label">{auditTypeLabel(type)}</span>
                  </div>
                ))}
              </div>
              {auditStats.top_targets?.length > 0 && (
                <Disclosure title="高频目标" summary={`${auditStats.top_targets.length} 个目标 · 按请求次数排序`} className="mt-3">
                  <div className="privacy-target-list">
                    {auditStats.top_targets.map((t) => (
                      <div key={t.target} className="privacy-target-row">
                        <span className="privacy-target-name">{t.target}</span>
                        <span className="privacy-target-count">{t.count} 次</span>
                      </div>
                    ))}
                  </div>
                </Disclosure>
              )}
            </>
          )}

          <Disclosure
            title="最近审计日志"
            summary={logLoading ? '正在读取最近 50 条…' : `${auditLog.length} 条 · 按事件类型筛选`}
            className="mt-3"
          >
            <div className="privacy-log-toolbar">
              <select
                className="privacy-select"
                value={logFilter}
                onChange={(e) => { setLogFilter(e.target.value); void loadAuditLogWithFilter(e.target.value) }}
                aria-label="按事件类型筛选审计日志"
              >
                <option value="">全部类型</option>
                <option value="api_call">API 调用</option>
                <option value="file_access">文件访问</option>
                <option value="config_change">配置变更</option>
              </select>
              <Button variant="ghost" size="xs" onClick={() => void loadAuditLog()}>刷新</Button>
            </div>
            {logLoading ? (
              <p className="privacy-empty">加载中…</p>
            ) : logError ? (
              <div className="privacy-empty">
                <p>读取审计日志失败：{logError}</p>
                <button type="button" className="mt-2 underline" onClick={() => void loadAuditLog()}>重试</button>
              </div>
            ) : auditLog.length === 0 ? (
              // 带筛选时「暂无日志」会被读成「一条都没发生过」，其实只是这一类没有。
              <p className="privacy-empty">
                {logFilter ? '这个类型还没有请求记录。换个类型，或把筛选改回「全部类型」再看看。' : '还没有请求记录。发起一次对话后，这里会逐条列出每一次调用。'}
              </p>
            ) : (
              <div className="privacy-log-list">
                {auditLog.map((entry, idx) => (
                  <div key={idx} className="privacy-log-row">
                    <span className="privacy-log-time">{formatDate(entry.timestamp, '-')}</span>
                    <span className="privacy-log-type">{auditTypeLabel(entry.type)}</span>
                    <span className="privacy-log-target" title={entry.target}>{entry.target}</span>
                    <span className="privacy-log-status">{auditStatusLabel(entry.status)}</span>
                  </div>
                ))}
              </div>
            )}
          </Disclosure>
        </PageSection>
      )}

      <PageSection
        title="数据管理"
        description="下列操作会直接修改本地数据，不可撤销。请确认后再执行。"
        actions={<span className="nd-meta">{actionLoading ? '处理中…' : '谨慎操作'}</span>}
      >
        <div className="privacy-actions">
          <Button variant="outline" disabled={actionLoading} title="删除所有会话及其消息，不可恢复" onClick={clearHistory}>
            清除所有对话历史
          </Button>
          {!disabled && (
            <Button variant="outline" disabled={actionLoading} title="清空审计数据库，不影响对话历史与 API 密钥" onClick={clearAuditLog}>
              清除审计日志
            </Button>
          )}
          <Button variant="outline" disabled={actionLoading} title="对存储在 providers.yaml 中的 API Key 做静态加密" onClick={encryptKeys}>
            加密 API 密钥
          </Button>
        </div>
        <p className="privacy-note">清除对话会同时断开实时连接并删除本地消息；加密只会改变密钥的存储形式，不会改动渠道配置。</p>
        <Disclosure title="这些操作会改变什么" summary="三条边界说明；执行前可展开核对" className="mt-3">
          <div className="privacy-explainer">
            <p><strong>清除所有对话历史</strong>：删除全部会话（含临时与已固定）及其消息记录，但保留审计日志、配置、密钥。</p>
            <p><strong>清除审计日志</strong>：仅清空审计数据库（事件记录），不影响对话历史或密钥。</p>
            <p><strong>加密 API 密钥</strong>：将 <code>providers.yaml</code> 中明文存储的 API Key 转为加密形式，重启后仍可正常使用。</p>
          </div>
        </Disclosure>
        {actionMessage && (
          <div role="status" className={'mt-3 border-l-2 py-1 pl-3 font-mono text-micro ' + (actionMessageType === 'ok' ? 'border-link text-foreground' : 'border-destructive text-destructive')}>
            {actionMessage}
          </div>
        )}
      </PageSection>
    </PageFrame>
  )

  // 筛选变更时立即用新值重新拉取（state 异步更新，不能直接复用 loadAuditLog）。
  async function loadAuditLogWithFilter(value: string) {
    if (disabled) return
    setLogLoading(true)
    try {
      const params = value ? `?event_type=${value}&limit=50` : '?limit=50'
      const res = await api.getAuditLog(params)
      setAuditLog(res.records)
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      if (isOmpDisabledError(msg)) { setDisabled(true); setDisabledReason(msg) }
      else log.debug('Failed to load audit log:', e)
    } finally {
      setLogLoading(false)
    }
  }
}
