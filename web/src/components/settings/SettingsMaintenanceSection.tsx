import { useEffect, useRef, useState } from 'react'
import {
  Copy,
  Download,
  FolderOpen,
  RefreshCw,
  RotateCw,
  Terminal,
  Trash2,
} from 'lucide-react'
import { api } from '@/api'
import { sectionMeta } from '@/lib/settingsCatalog'
import { showToast } from '@/lib/toast'
import { useScrollFade } from '@/lib/useScrollFade'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { StatusDot } from '@/components/ui/status-dot'
import { SettingsPanelError, SettingsSheet } from './SettingsPrimitives'
import { RemoteAccessSection } from './RemoteAccessSection'
import { PortableBackupSection } from './PortableBackupSection'
import { sectionState, type SettingsController } from './settingsSectionState'

interface LogsSnapshot {
  files: Array<{ name: string; size_mb: number }>
  count: number
  total_mb: number
  logs_dir: string
}

type LogsAction = 'load' | 'export' | 'clear' | 'uploads' | 'restart' | 'copy-dir' | 'copy-command'
type RestartState = 'idle' | 'restarting' | 'reconnecting' | 'reconnected' | 'timedout'

export function MaintenanceSection({ controller }: { controller: SettingsController }) {
  const section = sectionMeta('maintenance')
  const [logs, setLogs] = useState<LogsSnapshot | null>(null)
  const [logsError, setLogsError] = useState('')
  const [logsOpen, setLogsOpen] = useState(false)
  const [busy, setBusy] = useState<LogsAction | null>(null)
  const [receipt, setReceipt] = useState('')
  const [restartState, setRestartState] = useState<RestartState>('idle')
  const restartTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const logListRef = useScrollFade<HTMLDivElement>()

  const loadLogs = async (showSpinner = true) => {
    if (showSpinner) setBusy('load')
    setLogsError('')
    try {
      const result = await api.getLogFiles()
      setLogs({
        files: result.files,
        count: result.count,
        total_mb: result.total_mb,
        logs_dir: result.logs_dir,
      })
    } catch (error) {
      setLogsError(`日志读取失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      if (showSpinner) setBusy(null)
    }
  }

  useEffect(() => {
    void loadLogs(false)
    return () => {
      if (restartTimer.current) clearInterval(restartTimer.current)
    }
  }, [])

  const exportErrorLog = async () => {
    setBusy('export')
    try {
      const text = await api.getErrorLogText()
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `maxma-error-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`
      link.click()
      URL.revokeObjectURL(url)
      setReceipt('错误日志已导出')
    } catch (error) {
      showToast(`导出失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    } finally {
      setBusy(null)
    }
  }

  const clearOldLogs = async () => {
    const confirmed = await confirmAction({
      title: '清理旧日志',
      message: '清理旧日志轮转文件，保留当前日志。',
      confirmText: '清理',
    })
    if (!confirmed) return
    setBusy('clear')
    try {
      const result = await api.clearOldLogs()
      setReceipt(`已清理 ${result.deleted_count} 个旧日志，释放 ${result.freed_mb.toFixed(1)} MB`)
      await loadLogs(false)
    } catch (error) {
      showToast(`清理失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    } finally {
      setBusy(null)
    }
  }

  const clearUploads = async () => {
    const confirmed = await confirmAction({
      title: '回收旧上传',
      message: '回收 30 天前的上传缓存。历史图片仍会从会话消息按需读取，不受影响。',
      confirmText: '回收',
    })
    if (!confirmed) return
    setBusy('uploads')
    try {
      const result = await api.clearUploads(30)
      setReceipt(`已回收 ${result.deleted_count} 个旧上传文件，释放 ${result.freed_mb.toFixed(1)} MB`)
    } catch (error) {
      showToast(`回收失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    } finally {
      setBusy(null)
    }
  }

  const copyLogsDir = async () => {
    if (!logs?.logs_dir) return
    setBusy('copy-dir')
    try {
      await navigator.clipboard.writeText(logs.logs_dir)
      setReceipt('日志目录已复制')
    } catch {
      showToast('复制失败，请手动选择目录', 'error')
    } finally {
      setBusy(null)
    }
  }

  const copyWingetCommand = async () => {
    setBusy('copy-command')
    try {
      await navigator.clipboard.writeText('winget install --id Git.Git -e --source winget')
      setReceipt('已复制 winget 安装命令')
    } catch {
      showToast('复制失败，请手动执行 winget install --id Git.Git -e --source winget', 'error')
    } finally {
      setBusy(null)
    }
  }

  const restartBackend = async () => {
    const confirmed = await confirmAction({
      title: '重启后端服务',
      message: '当前对话会短暂中断，页面在服务恢复后自动重连。',
      danger: true,
      confirmText: '重启',
    })
    if (!confirmed) return
    setBusy('restart')
    setRestartState('restarting')
    try {
      await api.restart()
      setRestartState('reconnecting')
      const started = Date.now()
      restartTimer.current = setInterval(async () => {
        try {
          const response = await fetch('/api/health')
          if (response.ok) {
            if (restartTimer.current) clearInterval(restartTimer.current)
            restartTimer.current = null
            setRestartState('reconnected')
            setReceipt('后端服务已重新连接')
            setTimeout(() => window.location.reload(), 450)
            return
          }
        } catch {
          /* 服务重启期间连接失败是预期状态 */
        }
        if (Date.now() - started > 60000) {
          if (restartTimer.current) clearInterval(restartTimer.current)
          restartTimer.current = null
          setRestartState('timedout')
          setBusy(null)
          showToast('重启超时，请手动刷新页面', 'error')
        }
      }, 1500)
    } catch (error) {
      setRestartState('idle')
      setBusy(null)
      showToast(`重启失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    }
  }

  const shellError = controller.panelLoadErrors.shell
  const shellInfo = controller.shellInfo
  const shellLoaded = controller.shellLoaded
  const maxLogSize = Math.max(1, ...(logs?.files.map((file) => file.size_mb) ?? [1]))
  const restartStatus = {
    idle: { tone: 'success' as const, text: '服务运行中' },
    restarting: { tone: 'warning' as const, text: '正在发送重启指令' },
    reconnecting: { tone: 'warning' as const, text: '等待服务恢复' },
    reconnected: { tone: 'success' as const, text: '已重新连接' },
    timedout: { tone: 'error' as const, text: '重启超时' },
  }[restartState]

  return (
    <SettingsSheet section={section} {...sectionState(controller, 'maintenance')}>
      <PortableBackupSection />
      <div className="settings-ops-card">
        <div className="settings-ops-head">
          <div>
            <p className="settings-ops-title">命令执行环境</p>
            <p className="settings-ops-desc">Agent 运行 shell 命令时使用的本机解释器。</p>
          </div>
          {shellInfo?.bashOk ? <StatusDot tone="success" label="bash 可用" /> : null}
          {shellInfo && !shellInfo.bashOk ? <StatusDot tone="warning" label="已回退到 PowerShell" /> : null}
        </div>

        {shellError ? (
          <SettingsPanelError message={shellError} onRetry={() => void controller.reloadShell()} />
        ) : !shellLoaded ? (
          <p className="settings-ops-loading"><Spinner className="size-3" />正在检测命令环境…</p>
        ) : shellInfo === null ? (
          <div className="settings-shell-state">
            <Terminal aria-hidden />
            <span>
              <strong>命令环境未返回</strong>
              <small>后端没有提供 shell 能力信息，Agent 仍会按当前运行环境执行命令。</small>
            </span>
          </div>
        ) : shellInfo.bashOk ? (
          <div className="settings-shell-state">
            <Terminal aria-hidden />
            <span>
              <strong>bash 可用</strong>
              {shellInfo.bashPath ? <code>{shellInfo.bashPath}</code> : null}
            </span>
          </div>
        ) : (
          <div className="settings-shell-fallback">
            <div className="settings-shell-state">
              <Terminal aria-hidden />
              <span>
                <strong>当前使用 PowerShell</strong>
                <small>本机未找到 bash，命令已自动回退。安装 Git for Windows 并重启 Maxma 后可恢复 bash 语法。</small>
              </span>
            </div>
            <div className="settings-ops-actions">
              <Button
                variant="outline"
                size="sm"
                onClick={() => window.open('https://git-scm.com/download/win', '_blank', 'noopener,noreferrer')}
              >
                安装 Git for Windows
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy === 'copy-command'}
                onClick={() => void copyWingetCommand()}
              >
                {busy === 'copy-command' ? <Spinner className="size-3" /> : <Copy aria-hidden />}
                复制 winget 命令
              </Button>
            </div>
          </div>
        )}
      </div>

      <div className="settings-ops-card">
        <div className="settings-ops-head">
          <div>
            <p className="settings-ops-title">诊断日志</p>
            <p className="settings-ops-desc">
              {logs ? `${logs.count} 个文件，共 ${logs.total_mb.toFixed(1)} MB` : '查看日志占用、导出或清理轮转文件。'}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="刷新日志列表"
            disabled={busy === 'load'}
            onClick={() => void loadLogs()}
          >
            {busy === 'load' ? <Spinner className="size-3" /> : <RefreshCw aria-hidden />}
          </Button>
        </div>

        {logsError ? (
          <SettingsPanelError message={logsError} onRetry={() => void loadLogs()} />
        ) : logs ? (
          <>
            <div className="settings-log-dir">
              <FolderOpen aria-hidden />
              <code title={logs.logs_dir}>{logs.logs_dir}</code>
              <button
                type="button"
                className="settings-icon-action"
                aria-label="复制日志目录"
                disabled={busy === 'copy-dir'}
                onClick={() => void copyLogsDir()}
              >
                <Copy aria-hidden />
              </button>
            </div>

            <div className="settings-ops-actions">
              <Button variant="outline" size="sm" disabled={busy === 'export'} onClick={() => void exportErrorLog()}>
                {busy === 'export' ? <Spinner className="size-3" /> : <Download aria-hidden />}
                导出错误日志
              </Button>
              <Button variant="outline" size="sm" disabled={busy === 'clear'} onClick={() => void clearOldLogs()}>
                {busy === 'clear' ? <Spinner className="size-3" /> : <Trash2 aria-hidden />}
                清理旧日志
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={logsOpen}
                onClick={() => setLogsOpen((open) => !open)}
              >
                {logsOpen ? '收起文件' : `查看 ${logs.count} 个文件`}
              </Button>
            </div>

            {logsOpen ? (
              <div ref={logListRef} className="settings-log-list scroll-fade">
                {logs.files.length === 0 ? (
                  <p className="settings-log-empty">日志目录当前为空。</p>
                ) : logs.files.map((file) => (
                  <div key={file.name} className="settings-log-file">
                    <span className="settings-log-name">{file.name}</span>
                    <span className="settings-log-size"><i style={{ width: `${(file.size_mb / maxLogSize) * 100}%` }} /></span>
                    <span className="settings-log-mb">{file.size_mb.toFixed(2)} MB</span>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        ) : (
          <p className="settings-ops-loading"><Spinner className="size-3" />正在读取日志占用…</p>
        )}
      </div>

      <div className="settings-ops-card">
        <div className="settings-ops-head">
          <div>
            <p className="settings-ops-title">上传缓存</p>
            <p className="settings-ops-desc">回收 30 天前不再需要的上传文件。历史图片仍会从会话消息按需读取。</p>
          </div>
        </div>
        <div className="settings-ops-actions">
          <Button variant="outline" size="sm" disabled={busy === 'uploads'} onClick={() => void clearUploads()}>
            {busy === 'uploads' ? <Spinner className="size-3" /> : <Trash2 aria-hidden />}
            回收旧上传
          </Button>
        </div>
      </div>

      <div className="settings-ops-card settings-service-card">
        <div className="settings-ops-head">
          <div>
            <p className="settings-ops-title">后端服务</p>
            <p className="settings-ops-desc">配置或引擎异常时，可以重新启动后端。当前对话会短暂中断，服务恢复后自动重连。</p>
          </div>
          <span className="settings-service-state">
            <StatusDot tone={restartStatus.tone} pulse={restartState === 'restarting' || restartState === 'reconnecting'} />
            {restartStatus.text}
          </span>
        </div>
        <div className="settings-ops-actions">
          <Button
            variant="destructive"
            size="sm"
            disabled={busy === 'restart'}
            onClick={() => void restartBackend()}
          >
            {busy === 'restart' ? <Spinner className="size-3" /> : <RotateCw aria-hidden />}
            {restartState === 'reconnecting' ? '等待恢复…' : '重启后端'}
          </Button>
        </div>
      </div>

      <RemoteAccessSection />

      {receipt ? <p className="settings-ops-receipt" role="status">{receipt}</p> : null}
    </SettingsSheet>
  )
}
