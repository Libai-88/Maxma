import { useEffect, useRef, useState } from 'react'
import { RotateCw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { api } from '@/api'

type RestartPhase = 'idle' | 'restarting' | 'reconnecting' | 'reconnected' | 'timedout'

export function PluginRestartNotice({ restartRequired }: { restartRequired: boolean }) {
  const [phase, setPhase] = useState<RestartPhase>('idle')
  const [error, setError] = useState('')
  const pollRef = useRef<number | null>(null)
  const reloadRef = useRef<number | null>(null)
  const activeRef = useRef(true)

  const clearTimers = () => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current)
      pollRef.current = null
    }
    if (reloadRef.current !== null) {
      window.clearTimeout(reloadRef.current)
      reloadRef.current = null
    }
  }

  useEffect(() => {
    activeRef.current = true
    return () => {
      activeRef.current = false
      clearTimers()
    }
  }, [])

  if (!restartRequired) return null

  const restart = async () => {
    if (phase === 'restarting' || phase === 'reconnecting') return
    const confirmed = await confirmAction({
      title: '重启后端服务',
      message: '当前对话会短暂中断，页面会在服务恢复后自动刷新。',
      danger: true,
      confirmText: '重启',
    })
    if (!confirmed) return
    setError('')
    setPhase('restarting')
    try {
      await api.restart()
    } catch (err) {
      if (!activeRef.current) return
      setPhase('timedout')
      setError(`重启请求失败：${err instanceof Error ? err.message : String(err)}`)
      return
    }
    if (!activeRef.current) return
    setPhase('reconnecting')
    const started = Date.now()
    clearTimers()
    pollRef.current = window.setInterval(async () => {
      if (!activeRef.current) return
      try {
        const response = await fetch('/api/health')
        if (response.ok) {
          clearTimers()
          setPhase('reconnected')
          reloadRef.current = window.setTimeout(() => window.location.reload(), 450)
          return
        }
      } catch {
        /* 重启期间短暂断开属于预期 */
      }
      if (Date.now() - started > 60_000) {
        clearTimers()
        setPhase('timedout')
        setError('后端未在 60 秒内恢复，请检查服务状态后重试')
      }
    }, 1500)
  }

  const busy = phase === 'restarting' || phase === 'reconnecting'

  return (
    <div
      role="status"
      className="mb-4 border-l-2 border-[var(--clash)] py-1.5 pl-3"
    >
      <div className="flex items-center gap-2 font-mono text-micro text-[var(--clash)]">
        <RotateCw className="size-3.5" aria-hidden />
        插件改动需重启后端生效
      </div>
      <p className="mt-1 max-w-[70ch] text-meta leading-relaxed text-muted-foreground">
        当前后端进程仍按旧配置运行。重启后本页会自动刷新。
      </p>
      {phase === 'reconnected' ? (
        <p className="mt-1.5 font-mono text-micro text-success">后端已恢复，正在刷新页面…</p>
      ) : (
        <>
          {(phase === 'reconnecting' || phase === 'restarting') && (
            <p className="mt-1.5 font-mono text-micro text-[var(--clash)]">
              {phase === 'restarting' ? '正在发送重启指令…' : '等待后端恢复…'}
            </p>
          )}
          {error && <p className="mt-1.5 font-mono text-micro text-destructive">{error}</p>}
          <Button
            size="sm"
            variant="outline"
            className="mt-2"
            disabled={busy}
            onClick={() => void restart()}
          >
            <RotateCw className="mr-1 size-3.5" aria-hidden />
            {phase === 'timedout' ? '重试重启' : '重启后端生效'}
          </Button>
        </>
      )}
    </div>
  )
}
