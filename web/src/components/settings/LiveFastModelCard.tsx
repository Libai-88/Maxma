import { useEffect, useState } from 'react'
import { api } from '@/api'
import type { ProviderConfig } from '@/types'
import { Switch } from '@/components/ui/switch'
import { SettingRow } from './SettingsPrimitives'
import {
  getLiveFastModel, setLiveFastModel, isLiveDedicatedEnabled, setLiveDedicatedEnabled,
} from '@/lib/liveFastModel'

export function LiveFastModelCard() {
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const existing = getLiveFastModel()
  const [providerId, setProviderId] = useState(existing?.providerId || '')
  const [modelName, setModelName] = useState(existing?.modelName || '')
  const [fastActive, setFastActive] = useState(Boolean(existing))
  const [dedicated, setDedicated] = useState(isLiveDedicatedEnabled())
  const [notice, setNotice] = useState('')

  useEffect(() => {
    api.listProviders().then((res) => {
      const list = (res?.providers || []).filter((p) => p.enabled !== false && (p.models || []).length > 0)
      setProviders(list)
      if (!providerId && list[0]) {
        setProviderId(list[0].id)
        setModelName(list[0].models[0])
      }
    }).catch(() => { /* 渠道列表读取失败不阻塞其他设置 */ })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const selectedProvider = providers.find((p) => p.id === providerId)
  const modelOptions = selectedProvider?.models || []

  const enableFast = () => {
    if (!providerId || !modelName) { setNotice('请先选择渠道与模型'); return }
    setLiveFastModel({ providerId, modelName })
    setFastActive(true)
    setNotice(`已设置语音专用快模型：${providerId} / ${modelName}（下一次语音对话立即生效，主聊天模型不变）`)
  }
  const clearFast = () => {
    setLiveFastModel(null)
    setFastActive(false)
    setNotice('已清除语音专用快模型，语音对话将跟随当前界面选中的模型')
  }

  return (
    <section className="mt-4 rounded-lg border border-border p-4" aria-label="实时语音调度模型与专用会话" data-testid="live-fast-model-card">
      <div className="mb-2">
        <h3 className="text-body font-medium text-foreground">实时语音调度模型</h3>
        <p className="text-caption text-muted-foreground">为语音对话单独绑定一个响应快的模型（不改主聊天当前模型）。不设置时自动使用当前界面选中的模型。</p>
      </div>
      <div className="flex flex-wrap items-end gap-2 rounded-md border border-border p-3">
        <label className="flex flex-col gap-1 text-caption text-muted-foreground">
          渠道
          <select
            aria-label="语音快模型渠道"
            value={providerId}
            onChange={(e) => { setProviderId(e.target.value); const p = providers.find((x) => x.id === e.target.value); setModelName(p?.models?.[0] || '') }}
            className="rounded-md border border-border bg-background px-2 py-1.5 text-caption text-foreground"
          >
            {providers.map((p) => <option key={p.id} value={p.id}>{p.label || p.id}</option>)}
            {providers.length === 0 ? <option value="">暂无可用渠道</option> : null}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-caption text-muted-foreground">
          模型
          <select
            aria-label="语音快模型名称"
            value={modelName}
            onChange={(e) => setModelName(e.target.value)}
            className="rounded-md border border-border bg-background px-2 py-1.5 text-caption text-foreground"
          >
            {modelOptions.map((m) => <option key={m} value={m}>{m}</option>)}
            {modelOptions.length === 0 ? <option value="">请先选渠道</option> : null}
          </select>
        </label>
        <button type="button" onClick={enableFast} className="rounded-md border border-border px-3 py-1.5 text-caption text-foreground" aria-label="启用语音专用快模型">
          启用快模型
        </button>
        <button type="button" onClick={clearFast} disabled={!fastActive} className="rounded-md border border-border px-3 py-1.5 text-caption text-foreground disabled:opacity-50" aria-label="清除语音专用快模型">
          清除快模型
        </button>
      </div>
      <SettingRow
        label="语音专用桌面操控会话"
        description="实时语音的复杂指令走专用会话（开局固定 desktop_observe/desktop_act 双工具与精简提示词，不走工具搜索、不占主聊天上下文）；关闭或创建失败时自动回退原聊天会话。"
        control={<Switch checked={dedicated} onCheckedChange={(v) => { setDedicated(v); setLiveDedicatedEnabled(v) }} aria-label="语音专用桌面操控会话" />}
      />
      {fastActive ? <p className="mt-1 text-caption text-muted-foreground">当前快模型已启用：{getLiveFastModel()?.providerId} / {getLiveFastModel()?.modelName}</p> : null}
      {notice ? <p className="mt-2 text-caption text-foreground" role="status">{notice}</p> : null}
    </section>
  )
}
