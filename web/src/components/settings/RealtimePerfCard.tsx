import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api } from '@/api'
import type { RealtimePerfResponse } from '@/api/realtimePerfTypes'
import { formatCacheUsage, formatCount, formatMs } from './realtimePerfFormat'

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-caption text-muted-foreground">{label}</span>
      <span className="text-ui font-medium text-foreground">{value}</span>
    </div>
  )
}

export function RealtimePerfCard() {
  const [data, setData] = useState<RealtimePerfResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const res = await api.getRealtimePerf()
      setData(res)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取性能数据失败')
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = setInterval(() => { void load(true) }, 5000)
    return () => clearInterval(timer)
  }, [load])

  const voice = data?.latestVoice
  const llm = data?.latestLlm

  return (
    <section className="mt-4 rounded-lg border border-border p-4" aria-label="实时链路性能看板" data-testid="realtime-perf-card">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h3 className="text-body font-medium text-foreground">实时链路性能看板</h3>
          <p className="text-caption text-muted-foreground">每 5 秒自动刷新最近一轮语音与模型调用耗时；缓存字段缺失时如实显示「渠道未返回」。</p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1.5 text-caption text-foreground disabled:opacity-50"
          aria-label="刷新实时性能数据"
        >
          <RefreshCw className="size-3.5" aria-hidden />
          {loading ? '刷新中' : '刷新'}
        </button>
      </div>

      {error ? <p className="text-caption text-destructive" role="alert">{error}</p> : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Metric label="语音识别 ASR" value={formatMs(voice?.asrMs)} />
        <Metric label="句尾判停 VAD" value={formatMs(voice?.vadPauseMs)} />
        <Metric label="TTS 首声耗时" value={formatMs(voice?.firstTtsChunkMs)} />
        <Metric label="打断停声耗时" value={formatMs(voice?.bargeCancelMs)} />
        <Metric label="本地直通执行" value={formatMs(voice?.localExecMs)} />
        <Metric label="模型首字 TTFT" value={formatMs(llm?.ttftMs)} />
        <Metric label="首个工具调用" value={formatMs(llm?.firstToolCallMs)} />
        <Metric label="模型往返轮次" value={formatCount(llm?.toolRoundtrips, '轮')} />
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-caption text-muted-foreground">
        <span>Prompt 缓存：{llm ? formatCacheUsage(llm) : '渠道未返回'}</span>
        <span data-testid="realtime-perf-tool-search">tool_search 调用：{formatCount(llm?.toolSearchCount)}</span>
      </div>
    </section>
  )
}
