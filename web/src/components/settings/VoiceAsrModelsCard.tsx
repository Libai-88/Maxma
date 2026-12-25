import { useCallback, useEffect, useState } from 'react'
import type { AsrConfigResponse, AsrModelStatusItem } from '@/types/desktop'

type EngineKind = 'whisper' | 'sherpa-stream' | 'sherpa-sensevoice'

function engineForModel(m: AsrModelStatusItem): EngineKind {
  return m.kind === 'offline-sensevoice' ? 'sherpa-sensevoice' : 'sherpa-stream'
}

function kindLabel(kind: string): string {
  if (kind === 'offline-sensevoice') return '句末高精度终稿'
  return '边讲边出字幕（流式）'
}

export function VoiceAsrModelsCard() {
  const bridge = typeof window !== 'undefined' ? window.maxmaDesktop?.voice : undefined
  const supported = Boolean(bridge?.getAsrConfig)
  const [config, setConfig] = useState<AsrConfigResponse | null>(null)
  const [progress, setProgress] = useState<Record<string, number>>({})
  const [busyId, setBusyId] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    if (!bridge?.getAsrConfig) return
    try {
      const res = await bridge.getAsrConfig()
      if (res?.ok) setConfig(res)
    } catch { /* 状态轮询失败不打断页面 */ }
  }, [bridge])

  useEffect(() => {
    if (!supported) return
    void load()
    bridge?.onAsrModelEvent?.((ev) => {
      if (ev.type === 'progress' || ev.type === 'started') {
        setProgress((prev) => ({ ...prev, [ev.modelId]: ev.percent ?? prev[ev.modelId] ?? 0 }))
      } else if (ev.type === 'done' || ev.type === 'error') {
        setProgress((prev) => { const next = { ...prev }; delete next[ev.modelId]; return next })
        if (ev.type === 'error' && ev.message) setNotice(ev.message)
        void load()
      }
    })
    const timer = setInterval(() => { if (Object.keys(progress).length) void load() }, 2000)
    return () => {
      clearInterval(timer)
      bridge?.offAsrModelEvent?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, supported])

  if (!supported) return null

  const chooseWhisper = async () => {
    if (!bridge?.setAsrEngine) return
    setBusyId('whisper')
    const r = await bridge.setAsrEngine({ engine: 'whisper' })
    setNotice(r.ok ? '已切换为随包 Whisper 离线识别' : (r.message || '切换失败'))
    setBusyId('')
    await load()
  }

  const download = async (m: AsrModelStatusItem) => {
    if (!bridge?.downloadAsrModel) return
    setNotice('')
    setBusyId(m.id)
    // 立刻把 0% 画出来：237MB 在慢网下要几十秒，不能等第一个进度事件才告诉用户"开始了"。
    setProgress((prev) => ({ ...prev, [m.id]: 0 }))
    const r = await bridge.downloadAsrModel(m.id)
    setBusyId('')
    if (!r.ok && r.message) {
      setProgress((prev) => { const next = { ...prev }; delete next[m.id]; return next })
      setNotice(r.message)
    } else if (r.ok) {
      // 下载完直接启用：用户点「一键下载」就是想用它，不该再多点一次「设为默认」。
      const en = await bridge.setAsrEngine?.({ engine: engineForModel(m), modelId: m.id })
      setNotice(en?.ok ? `${m.title} 已下载并通过 SHA-256 校验，已自动切换启用` : `${m.title} 已下载，但启用失败（${en?.message || '未知原因'}），仍保持原引擎`)
    }
    await load()
  }

  const enableModel = async (m: AsrModelStatusItem) => {
    if (!bridge?.setAsrEngine) return
    setBusyId(m.id)
    const engine = engineForModel(m)
    const r = await bridge.setAsrEngine({ engine, modelId: m.id })
    setNotice(r.ok ? `已启用 ${m.title}（模型自检通过）` : (r.message || '启用失败，仍保持原引擎'))
    setBusyId('')
    await load()
  }

  const cancelDownload = async (id: string) => {
    await bridge?.cancelAsrModelDownload?.(id)
  }

  return (
    <section className="mt-4 rounded-lg border border-border p-4" aria-label="语音识别引擎与模型下载" data-testid="voice-asr-models-card">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-body font-medium text-foreground">语音识别引擎（本地离线）</h3>
          <p className="text-caption text-muted-foreground">
            默认优先本地流式 Paraformer（准确率与延迟都明显优于随包 Whisper，且能边讲边出字）；未下载时自动回退随包 Whisper，保证开麦就能用。下载源国内 ModelScope 优先，校验 SHA-256，模型存在数据目录（升级不丢、断网可用）。
          </p>
        </div>
        <span className="text-caption text-muted-foreground" data-testid="asr-effective-engine">
          当前生效：{config?.effectiveEngine === 'sherpa-stream' ? '流式增强引擎' : config?.effectiveEngine === 'sherpa-sensevoice' ? 'SenseVoice 高精度' : 'Whisper 随包'}
        </span>
      </div>

      <div className="rounded-md border border-border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-ui font-medium text-foreground">Whisper 随包离线（57MB，兜底）</div>
            <div className="text-caption text-muted-foreground">无需下载，隐私完全本地；实测同句准确率低于 Paraformer、单句约 1.1s，只在增强模型缺失时使用。</div>
          </div>
          <button
            type="button"
            onClick={() => void chooseWhisper()}
            disabled={config?.effectiveEngine === 'whisper' || busyId === 'whisper'}
            className="rounded-md border border-border px-3 py-1.5 text-caption text-foreground disabled:opacity-50"
            aria-label="使用 Whisper 随包默认识别"
          >
            {config?.effectiveEngine === 'whisper' ? '当前默认' : '设为默认'}
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-col gap-3">
        {(config?.models || []).map((m) => {
          const pct = progress[m.id]
          const isDownloading = typeof pct === 'number' || m.downloading
          const eng = engineForModel(m)
          const isActive = config?.effectiveEngine === eng && config?.activeModelId === m.id
          return (
            <div key={m.id} className="rounded-md border border-border p-3" data-testid={`asr-model-${m.id}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-ui font-medium text-foreground">{m.title}</span>
                  <span className="rounded-md bg-muted/40 px-2 py-0.5 text-caption text-muted-foreground">{kindLabel(m.kind)}</span>
                  <span className="text-caption text-muted-foreground">{isDownloading ? `下载中 ${pct ?? 0}%` : m.installed ? '已下载' : `未下载`}</span>
                </div>
                <div className="flex items-center gap-2">
                  {isDownloading ? (
                    <button type="button" onClick={() => void cancelDownload(m.id)} className="rounded-md border border-border px-3 py-1.5 text-caption text-foreground">取消下载</button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void download(m)}
                      disabled={Boolean(busyId)}
                      className="rounded-md border border-border px-3 py-1.5 text-caption text-foreground disabled:opacity-50"
                      aria-label={`下载 ${m.title}`}
                    >
                      {m.installed ? '重新下载/修复' : '一键下载'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void enableModel(m)}
                    disabled={!m.installed || isActive || Boolean(busyId)}
                    title={m.installed ? '启用前自动做 SHA-256 与模型加载自检' : '请先下载模型（下载完成后才可设为默认）'}
                    className="rounded-md border border-border px-3 py-1.5 text-caption text-foreground disabled:opacity-50"
                    aria-label={`设为默认 ${m.id}`}
                  >
                    {isActive ? '当前使用' : m.installed ? '设为默认' : '下载后可启用'}
                  </button>
                </div>
              </div>
              {isDownloading ? (
                <div className="mt-2 h-1.5 rounded-md bg-muted/40">
                  <div className="h-1.5 rounded-md bg-primary" style={{ width: `${Math.min(100, pct ?? 0)}%` }} />
                </div>
              ) : null}
              {m.note ? <p className="mt-2 text-caption text-muted-foreground">{m.note}</p> : null}
              {m.license ? <p className="mt-1 text-caption text-muted-foreground">来源：ModelScope / Hugging Face · 许可：{m.license}</p> : null}
            </div>
          )
        })}
      </div>

      {config?.fallbackReason && !config?.savedEngineRaw ? (
        <p className="mt-3 text-caption text-muted-foreground">提示：增强模型还没下载，当前用随包 Whisper 顶着（开麦就能用）。点上面任一「一键下载」，下载并通过校验后会自动切换到更准的本地引擎。</p>
      ) : config?.fallbackReason ? (
        <p className="mt-3 text-caption text-muted-foreground">提示：你之前选的增强模型当前未就绪（{config.fallbackReason}），已自动回退 Whisper 保证语音可用。</p>
      ) : null}
      {notice ? <p className="mt-3 text-caption text-foreground" role="status" aria-label="语音识别引擎操作结果">{notice}</p> : null}
    </section>
  )
}
