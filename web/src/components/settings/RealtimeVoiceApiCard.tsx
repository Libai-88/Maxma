import { useEffect, useState } from 'react'

export function RealtimeVoiceApiCard() {
  const voice = typeof window !== 'undefined' ? window.maxmaDesktop?.voice : undefined
  const [supported, setSupported] = useState(false)
  const [providerKind, setProviderKind] = useState<'openai-realtime' | 'dashscope-omni'>('openai-realtime')
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [hasApiKey, setHasApiKey] = useState(false)
  const [ack, setAck] = useState(false)
  const [active, setActive] = useState(false)
  const [envOff, setEnvOff] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!voice?.getRealtimeApiConfig || !voice.setRealtimeApiConfig) { setSupported(false); return }
    setSupported(true)
    voice.getRealtimeApiConfig().then((r) => {
      if (!r?.ok) return
      setProviderKind(r.config.providerKind)
      setBaseUrl(r.config.baseUrl || '')
      setModel(r.config.model || '')
      setHasApiKey(r.config.hasApiKey)
      setAck(r.config.dataBoundaryAck)
      setActive(r.enabled)
      setEnvOff(Boolean(r.envOff))
    }).catch(() => {})
  }, [voice])

  if (!supported) return null

  const save = async (enable: boolean) => {
    if (!voice?.setRealtimeApiConfig || busy) return
    setBusy(true)
    try {
      const r = await voice.setRealtimeApiConfig({
        enabled: enable,
        providerKind,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim() || undefined,
        dataBoundaryAck: ack,
      })
      if (!r?.ok) { setNotice(r?.message || '保存失败'); return }
      setActive(Boolean(r.enabled))
      if (enable) setApiKey('')
      setNotice(enable
        ? (r.enabled ? `极速云语音已开启，重开实时语音会话后生效。${r.restartHint || ''}` : '配置已保存，但当前未生效（请检查环境变量或数据边界确认）')
        : '已关闭极速云语音，实时语音将走本地离线管线。')
    } catch (err) {
      setNotice(`保存异常：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="mt-4 rounded-lg border border-border p-4" aria-label="极速云语音实时接口" data-testid="realtime-voice-api-card">
      <div className="mb-2">
        <h3 className="text-body font-medium text-foreground">极速云语音（Speech-to-Speech 实时接口，默认关闭）</h3>
        <p className="text-caption text-muted-foreground">
          用云端实时语音模型直接边听边说并调用桌面工具，省去本地分段识别往返。当前状态：{active ? '已开启（仍需确认数据边界）' : '未启用（默认关闭）'}。
        </p>
        <p className="text-caption text-muted-foreground">
          数据边界说明：此模式会把麦克风音频流发送给你选择的实时语音 API 服务商，按服务商实时语音价格计费；与本地离线语音不同。未开启时不会创建任何外部连接。
        </p>
        {envOff ? <p className="text-caption text-foreground" role="status">检测到环境变量 MAXMA_VOICE_REALTIME_API=off，云端实时语音已被强制关闭。</p> : null}
      </div>
      <div className="flex flex-wrap items-end gap-2 rounded-md border border-border p-3">
        <label className="flex flex-col gap-1 text-caption text-muted-foreground">
          协议类型
          <select
            aria-label="实时语音协议类型"
            value={providerKind}
            onChange={(e) => setProviderKind(e.target.value as 'openai-realtime' | 'dashscope-omni')}
            className="rounded-md border border-border bg-background px-2 py-1.5 text-caption text-foreground"
          >
            <option value="openai-realtime">OpenAI Realtime 兼容</option>
            <option value="dashscope-omni">DashScope Omni 兼容（未实测）</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-caption text-muted-foreground">
          接口地址（wss://，可留空用默认）
          <input
            aria-label="实时语音接口地址"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={providerKind === 'dashscope-omni' ? 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime' : 'wss://api.openai.com/v1/realtime'}
            className="rounded-md border border-border bg-background px-2 py-1.5 text-caption text-foreground"
          />
        </label>
        <label className="flex flex-col gap-1 text-caption text-muted-foreground">
          模型名（可留空）
          <input
            aria-label="实时语音模型名称"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={providerKind === 'dashscope-omni' ? 'qwen-omni-turbo-realtime' : 'gpt-4o-realtime-preview'}
            className="rounded-md border border-border bg-background px-2 py-1.5 text-caption text-foreground"
          />
        </label>
        <label className="flex flex-col gap-1 text-caption text-muted-foreground">
          API Key{hasApiKey ? '（已保存，留空不修改）' : '（必填）'}
          <input
            type="password"
            aria-label="实时语音 API Key"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={hasApiKey ? '已保存，不修改可留空' : '粘贴你的实时语音 API Key'}
            autoComplete="off"
            className="rounded-md border border-border bg-background px-2 py-1.5 text-caption text-foreground"
          />
        </label>
      </div>
      <label className="mt-2 flex items-center gap-2 text-caption text-foreground">
        <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} aria-label="确认云端音频流数据边界" />
        我知晓：开启后麦克风音频流会上传到所选服务商并计费，且云端只能调用本机安全桌面工具（高危操作仍需本地确认）。
      </label>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || !ack || (!apiKey.trim() && !hasApiKey)}
          onClick={() => void save(true)}
          className="rounded-md border border-border px-3 py-1.5 text-caption text-foreground disabled:opacity-50"
          aria-label="启用极速云语音"
        >
          保存并启用极速云语音
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void save(false)}
          className="rounded-md border border-border px-3 py-1.5 text-caption text-foreground disabled:opacity-50"
          aria-label="关闭极速云语音"
        >
          关闭并回到本地语音
        </button>
      </div>
      {notice ? <p className="mt-2 text-caption text-foreground" role="status">{notice}</p> : null}
    </section>
  )
}
