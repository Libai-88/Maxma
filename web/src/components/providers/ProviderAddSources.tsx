import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Disclosure } from '@/components/layout/PageFrame'
import { Download } from 'lucide-react'
import type { PluginModelRef } from '@/lib/providerScope'

export interface ProviderAddSourcesProps {
  magpieRunning: boolean | null
  magpieBusy: boolean
  onSyncMagpie: () => void
  localPreset: 'ollama' | 'lmstudio'
  onLocalPresetChange: (preset: 'ollama' | 'lmstudio') => void
  localSetupBusy: boolean
  onSetupLocalModel: () => void
  pluginModels: PluginModelRef[]
}

export function ProviderAddSources(props: ProviderAddSourcesProps) {
  const {
    magpieRunning, magpieBusy, onSyncMagpie,
    localPreset, onLocalPresetChange, localSetupBusy, onSetupLocalModel,
    pluginModels,
  } = props

  return (
    <>
      {/* Magpie 是可选的第三方网关：装了就自动接入，没装不影响任何现有渠道。
          这里只做引导与重新检测，不代装、不静默写入。 */}
      <Disclosure
        title="Magpie 网关（可选）"
        summary={magpieRunning === true
          ? '已检测到本机 Magpie，可一键同步模型'
          : magpieRunning === false
            ? '未检测到 Magpie；装好后可自动接入'
            : '正在检测…'}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={magpieBusy} onClick={() => onSyncMagpie()}>
            {magpieBusy ? <Spinner className="size-3" /> : <Download className="size-3.5" />} 同步 Magpie 模型
          </Button>
          {magpieRunning === true && (
            <span className="text-meta text-muted-foreground">Magpie 正在运行</span>
          )}
        </div>
        <p className="mt-3 max-w-[72ch] text-meta leading-relaxed text-muted-foreground">
          Magpie 把你在各家 AI 服务的订阅与 Key 汇总成一个本地网关，一条配置就能用上全部模型。
          它是独立开源项目（MIT），不属于 Maxma。便携包内附官方安装包，见
          <span className="font-mono"> magpie\README.md </span>；已在用的机器无需安装，Maxma 会自动识别。
        </p>
      </Disclosure>

      <Disclosure title="本地模型（Ollama / LM Studio）" summary="无需 API Key；检测到本机服务并有模型时才写入渠道">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={localPreset}
            disabled={localSetupBusy}
            onChange={(e) => onLocalPresetChange(e.target.value === 'lmstudio' ? 'lmstudio' : 'ollama')}
            className="border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-caption text-foreground outline-none focus-visible:border-brand"
          >
            <option value="ollama">Ollama（127.0.0.1:11434）</option>
            <option value="lmstudio">LM Studio（127.0.0.1:1234）</option>
          </select>
          <Button variant="outline" size="sm" disabled={localSetupBusy} onClick={() => onSetupLocalModel()}>
            {localSetupBusy ? <Spinner className="size-3" /> : <Download className="size-3.5" />} 探测并接入
          </Button>
        </div>
        <p className="mt-3 max-w-[72ch] text-meta leading-relaxed text-muted-foreground">
          只探测本机服务；可达且有模型时才写入渠道，连不上不会留下死配置。接入后本地推理成本为 0，失败会自动切到下一个有凭据的渠道。
        </p>
      </Disclosure>

      {pluginModels.length > 0 && (
        <Disclosure title="插件提供的模型" summary={`${pluginModels.length} 个模型 · 由插件注入`}>
          <div className="flex flex-wrap gap-1.5">
            {pluginModels.map((m, i) => (
              <span key={i} className="cap-tool-chip">{m.displayName || m.name}</span>
            ))}
          </div>
        </Disclosure>
      )}
    </>
  )
}
