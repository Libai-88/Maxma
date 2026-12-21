import { useEffect, useState } from 'react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { showToast } from '@/lib/toast'
import type { ProviderConfig } from '@/types'

interface ProviderEditDialogProps {
  provider: ProviderConfig | null
  onOpenChange: (open: boolean) => void
  onSaved: () => Promise<void> | void
}

function splitModels(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

/**
 * 编辑已有渠道。
 *
 * 创建表单此前只能“新建”，凭据不可解密或 base_url 变更时用户只能删除重建；
 * 这个对话框复用同一套字段，但 API Key 留空表示保留原密文。
 */
export function ProviderEditDialog({ provider, onOpenChange, onSaved }: ProviderEditDialogProps) {
  const [label, setLabel] = useState('')
  const [providerType, setProviderType] = useState('openai')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [modelsText, setModelsText] = useState('')
  const [supportsVision, setSupportsVision] = useState(false)
  const [visionModelsText, setVisionModelsText] = useState('')
  // 采样与窗口参数：后端一直支持，但此前 UI 没有入口，用户建自建渠道时
  // 连「上下文窗口多大」「是否支持思考档位」都填不了。
  const [contextWindow, setContextWindow] = useState('')
  const [maxTokens, setMaxTokens] = useState('')
  const [temperature, setTemperature] = useState('')
  const [topP, setTopP] = useState('')
  const [timeoutSec, setTimeoutSec] = useState('')
  const [reasoning, setReasoning] = useState(false)
  const [extraHeadersText, setExtraHeadersText] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!provider) return
    setLabel(provider.label ?? '')
    setProviderType(provider.provider_type ?? 'openai')
    setBaseUrl(provider.base_url ?? '')
    setApiKey('')
    setModelsText((provider.models ?? []).join('\n'))
    setSupportsVision(provider.supports_vision === true)
    setVisionModelsText((provider.vision_models ?? []).join('\n'))
    setContextWindow(provider.context_window ? String(provider.context_window) : '')
    setMaxTokens(provider.max_tokens ? String(provider.max_tokens) : '')
    setTemperature(provider.temperature !== undefined && provider.temperature !== null ? String(provider.temperature) : '')
    setTopP(provider.top_p !== undefined && provider.top_p !== null ? String(provider.top_p) : '')
    setTimeoutSec(provider.timeout ? String(provider.timeout) : '')
    setReasoning(provider.reasoning === true)
    setExtraHeadersText(
      provider.extra_headers && Object.keys(provider.extra_headers).length > 0
        ? Object.entries(provider.extra_headers).map(([key, value]) => `${key}: ${value}`).join('\n')
        : '',
    )
    setSaving(false)
  }, [provider])

  const save = async () => {
    if (!provider) return
    if (!label.trim() || !baseUrl.trim()) {
      showToast('请填写名称与 Base URL', 'warning')
      return
    }
    // 数值字段在提交前解析：非法值直接指出是哪一项，不让它变成一条笼统的 422。
    const numeric: Array<{ key: string; raw: string; min: number; max: number; label: string }> = [
      { key: 'context_window', raw: contextWindow, min: 1, max: 10_000_000, label: '上下文窗口' },
      { key: 'max_tokens', raw: maxTokens, min: 1, max: 10_000_000, label: '最大输出' },
      { key: 'temperature', raw: temperature, min: 0, max: 2, label: 'temperature' },
      { key: 'top_p', raw: topP, min: 0, max: 1, label: 'top_p' },
      { key: 'timeout', raw: timeoutSec, min: 1, max: 3600, label: '超时（秒）' },
    ]
    const parsed: Record<string, number | null> = {}
    for (const field of numeric) {
      const raw = field.raw.trim()
      if (!raw) { parsed[field.key] = null; continue }
      const value = Number(raw)
      if (!Number.isFinite(value) || value < field.min || value > field.max) {
        showToast(`${field.label} 需在 ${field.min}–${field.max} 之间`, 'warning')
        return
      }
      parsed[field.key] = value
    }

    // 额外请求头按 `Key: Value` 每行一条；解析失败要说清是哪一行。
    const extraHeaders: Record<string, string> = {}
    for (const line of extraHeadersText.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const index = trimmed.indexOf(':')
      if (index <= 0) {
        showToast(`请求头格式应为「名称: 值」，这一行无法解析：${trimmed.slice(0, 40)}`, 'warning')
        return
      }
      const key = trimmed.slice(0, index).trim()
      const value = trimmed.slice(index + 1).trim()
      if (!/^[A-Za-z0-9-]+$/.test(key)) {
        showToast(`请求头名称只能包含字母、数字与连字符：${key}`, 'warning')
        return
      }
      extraHeaders[key] = value
    }

    const id = provider.id ?? provider.label
    const visionModels = splitModels(visionModelsText)
    setSaving(true)
    try {
      await api.updateProvider(id, {
        label: label.trim(),
        provider_type: providerType.trim() || 'openai',
        base_url: baseUrl.trim(),
        models: splitModels(modelsText),
        supports_vision: supportsVision,
        // 显式传空数组 = 清空白名单，回退到 supports_vision 总开关。
        vision_models: visionModels,
        reasoning,
        context_window: parsed.context_window ?? null,
        max_tokens: parsed.max_tokens ?? null,
        temperature: parsed.temperature ?? null,
        top_p: parsed.top_p ?? null,
        timeout: parsed.timeout ?? null,
        extra_headers: extraHeaders,
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
      })
      showToast('渠道已更新')
      await onSaved()
      onOpenChange(false)
    } catch (error) {
      showToast('更新失败: ' + (error instanceof Error ? error.message : String(error)), 'error')
    } finally {
      setSaving(false)
    }
  }

  const keyPlaceholder = provider?.api_key_status === 'decrypt_failed'
    ? '当前密文解不开，请重新填写 API Key'
    : '留空保留现有凭据'

  return (
    <Dialog open={provider !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>编辑渠道 · {provider?.label ?? ''}</DialogTitle>
          <DialogDescription>
            API Key 留空表示保留原密文；填写后会用当前 credential.key 重新加密。
          </DialogDescription>
        </DialogHeader>

        <div className="grid max-h-[70vh] grid-cols-1 gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
          <label className="text-meta text-muted-foreground">名称
            <Input className="mt-1" value={label} onChange={(event) => setLabel(event.target.value)} />
          </label>
          <label className="text-meta text-muted-foreground">Provider 类型
            <Input className="mt-1" value={providerType} onChange={(event) => setProviderType(event.target.value)} />
          </label>
          <label className="text-meta text-muted-foreground sm:col-span-2">Base URL
            <Input className="mt-1" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />
          </label>
          <label className="text-meta text-muted-foreground sm:col-span-2">API Key
            <Input
              className="mt-1"
              type="password"
              value={apiKey}
              placeholder={keyPlaceholder}
              autoComplete="new-password"
              onChange={(event) => setApiKey(event.target.value)}
            />
          </label>
          <label className="text-meta text-muted-foreground sm:col-span-2">模型 ID（每行一个，也可逗号分隔）
            <Textarea
              className="mt-1 min-h-24 font-mono text-caption"
              value={modelsText}
              onChange={(event) => setModelsText(event.target.value)}
            />
          </label>
          <label className="flex items-center justify-between gap-2 text-meta text-muted-foreground sm:col-span-2">
            <span>该渠道默认支持图片输入</span>
            <Switch checked={supportsVision} onCheckedChange={setSupportsVision} aria-label="默认支持图片输入" />
          </label>
          <label className="text-meta text-muted-foreground sm:col-span-2">
            视觉模型白名单（每行一个；留空则沿用上面的总开关）
            <Textarea
              className="mt-1 min-h-20 font-mono text-caption"
              value={visionModelsText}
              placeholder={supportsVision ? '留空 = 该渠道全部模型都按视觉模型处理' : '填写后只有这些模型接受图片'}
              onChange={(event) => setVisionModelsText(event.target.value)}
            />
          </label>

          <div className="sm:col-span-2 mt-1 border-t border-border/70 pt-3">
            <p className="text-micro text-muted-foreground">
              采样与窗口参数留空即用服务端默认。自建渠道建议至少填上下文窗口，否则按 128k 估算。
            </p>
          </div>
          <label className="text-meta text-muted-foreground">上下文窗口（tokens）
            <Input className="mt-1" inputMode="numeric" placeholder="128000" value={contextWindow} onChange={(event) => setContextWindow(event.target.value)} />
          </label>
          <label className="text-meta text-muted-foreground">最大输出（tokens）
            <Input className="mt-1" inputMode="numeric" placeholder="8192" value={maxTokens} onChange={(event) => setMaxTokens(event.target.value)} />
          </label>
          <label className="text-meta text-muted-foreground">temperature（0–2）
            <Input className="mt-1" inputMode="decimal" placeholder="0.7" value={temperature} onChange={(event) => setTemperature(event.target.value)} />
          </label>
          <label className="text-meta text-muted-foreground">top_p（0–1）
            <Input className="mt-1" inputMode="decimal" placeholder="1" value={topP} onChange={(event) => setTopP(event.target.value)} />
          </label>
          <label className="text-meta text-muted-foreground">请求超时（秒）
            <Input className="mt-1" inputMode="numeric" placeholder="120" value={timeoutSec} onChange={(event) => setTimeoutSec(event.target.value)} />
          </label>
          <label className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
            <span>该渠道支持思考档位</span>
            <Switch checked={reasoning} onCheckedChange={setReasoning} aria-label="该渠道支持思考档位" />
          </label>
          <label className="text-meta text-muted-foreground sm:col-span-2">
            额外请求头（每行一条，格式 名称: 值）
            <Textarea
              className="mt-1 min-h-20 font-mono text-caption"
              value={extraHeadersText}
              placeholder="X-Custom-Header: value"
              onChange={(event) => setExtraHeadersText(event.target.value)}
            />
          </label>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>取消</Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? <Spinner className="size-3" /> : null} 保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
