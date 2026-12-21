import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Spinner } from '@/components/ui/spinner'
import { Disclosure } from '@/components/layout/PageFrame'
import { Plus } from 'lucide-react'
import { PRESETS, type ProviderFormState } from '@/lib/providerPresets'

export interface ProviderCreateFormProps {
  form: ProviderFormState
  onFormChange: (next: ProviderFormState) => void
  creating: boolean
  formBusy: 'test' | 'discover' | null
  formModels: string[]
  pickedModels: string[]
  onTogglePickedModel: (model: string) => void
  onTestConnection: () => void
  onDiscoverModels: () => void
  onCreate: () => void
}

export function ProviderCreateForm(props: ProviderCreateFormProps) {
  const {
    form, onFormChange, creating, formBusy, formModels, pickedModels,
    onTogglePickedModel, onTestConnection, onDiscoverModels, onCreate,
  } = props

  return (
    <Disclosure title="添加自定义渠道" summary={`${PRESETS.length} 个预设 · OpenAI 兼容 / Anthropic；Key 只存加密信封`}>
      <div className="mb-4 flex flex-wrap border-b border-[var(--nd-rule)]">
        {PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            aria-pressed={form.provider_type === preset.id}
            onClick={() => onFormChange({ ...form, provider_type: preset.id, base_url: preset.baseUrl })}
            className={`border-b-2 px-2.5 py-1.5 font-mono text-micro transition-colors duration-fast ease-standard focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/55 ${form.provider_type === preset.id ? 'border-brand text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-meta text-muted-foreground">名称
          <Input className="mt-1" value={form.label} onChange={(e) => onFormChange({ ...form, label: e.target.value })} placeholder="我的渠道" />
        </label>
        <label className="text-meta text-muted-foreground">Base URL
          <Input className="mt-1" value={form.base_url} onChange={(e) => onFormChange({ ...form, base_url: e.target.value })} />
        </label>
        <label className="text-meta text-muted-foreground sm:col-span-2">API Key
          <Input className="mt-1" type="password" value={form.api_key} onChange={(e) => onFormChange({ ...form, api_key: e.target.value })} placeholder="sk-…（本地服务可留空）" />
        </label>
        <label className="flex items-center justify-between gap-2 text-meta text-muted-foreground sm:col-span-2">
          <span>该渠道的模型支持图片输入<span className="ml-1 opacity-70">（开启后图片附件会作为 pi 原生 ImageContent 发送）</span></span>
          <Switch checked={form.supports_vision} onCheckedChange={(v) => onFormChange({ ...form, supports_vision: v })} aria-label="支持图片输入" />
        </label>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--nd-rule)] pt-3">
        <p className="font-mono text-micro text-muted-foreground">Key 经信封加密存储，界面只显示脱敏值。</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" disabled={formBusy !== null} onClick={() => onTestConnection()}>
            {formBusy === 'test' ? <Spinner className="size-3" /> : null} 测试连接
          </Button>
          <Button variant="ghost" size="sm" disabled={formBusy !== null} onClick={() => onDiscoverModels()}>
            {formBusy === 'discover' ? <Spinner className="size-3" /> : null} 拉取模型
          </Button>
          <Button size="sm" disabled={creating} onClick={() => onCreate()}>
            {creating ? <Spinner className="size-3" /> : <Plus />} 添加
          </Button>
        </div>
      </div>
      {formModels.length > 0 && (
        <div className="mt-3 border-y border-[var(--nd-rule)] py-2">
          <p className="mb-1.5 font-mono text-micro text-muted-foreground">发现 {formModels.length} 个模型，勾选要启用的（默认全选）</p>
          <div className="grid max-h-40 grid-cols-1 gap-x-4 overflow-y-auto scrollbar-thin sm:grid-cols-2">
            {formModels.map((m) => {
              const on = pickedModels.includes(m)
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => onTogglePickedModel(m)}
                  aria-pressed={on}
                  className={`flex items-center gap-2 border-b border-[var(--nd-rule)] py-1.5 text-left font-mono text-micro transition-colors duration-fast ${on ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  <span className={`inline-block size-2 border ${on ? 'border-brand bg-brand' : 'border-[var(--nd-rule-strong)]'}`} />
                  {m}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </Disclosure>
  )
}
