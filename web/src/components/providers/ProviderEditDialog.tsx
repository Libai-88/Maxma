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
  const [reasoning, setReasoning] = useState(false)
  const [supportsVision, setSupportsVision] = useState(false)
  const [visionModelsText, setVisionModelsText] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!provider) return
    setLabel(provider.label ?? '')
    setProviderType(provider.provider_type ?? 'openai')
    setBaseUrl(provider.base_url ?? '')
    setApiKey('')
    setModelsText((provider.models ?? []).join('\n'))
    setReasoning(provider.reasoning === true)
    setSupportsVision(provider.supports_vision === true)
    setVisionModelsText((provider.vision_models ?? []).join('\n'))
    setSaving(false)
  }, [provider])

  const save = async () => {
    if (!provider) return
    if (!label.trim() || !baseUrl.trim()) {
      showToast('请填写名称与 Base URL', 'warning')
      return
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
        reasoning,
        supports_vision: supportsVision,
        // 显式传空数组 = 清空白名单，回退到 supports_vision 总开关。
        vision_models: visionModels,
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
            <span>该渠道的模型支持思考档位</span>
            <Switch checked={reasoning} onCheckedChange={setReasoning} aria-label="支持思考档位" />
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
