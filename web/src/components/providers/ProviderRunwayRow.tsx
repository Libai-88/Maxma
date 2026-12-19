import type { ProviderConfig } from '@/types'
import type { ProviderRunwayEntry } from '@/lib/providerRunway'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Spinner } from '@/components/ui/spinner'
import { StatusDot } from '@/components/ui/status-dot'
import { ArrowDown, ArrowUp, CheckCircle2, ChevronDown, Trash2 } from 'lucide-react'

function providerKindLabel(provider: ProviderConfig): string {
  if (provider.builtin) return '内置免费'
  if (provider.provider_type === 'anthropic') return 'Anthropic'
  if (provider.provider_type === 'ollama' || provider.provider_type === 'lmstudio') return '本地服务'
  return provider.provider_type || 'OpenAI 兼容'
}

function credentialLabel(provider: ProviderConfig): string {
  if (provider.builtin) return '由 Maxma 管理'
  if (provider.api_key_status === 'decrypt_failed') return '凭据不可解密'
  if (provider.api_key_configured === false) return '未配置 Key'
  return '凭据可用'
}

interface RunwayHealth {
  label: string
  detail: string
  tone: 'success' | 'warning' | 'error' | 'muted'
  latencyMs: number | null
}

function runwayHealth(
  provider: ProviderConfig,
  local: { ok: boolean; message?: string; latencyMs?: number } | undefined,
): RunwayHealth {
  const latencyMs = local?.latencyMs ?? provider.health_latency_ms ?? null
  if (local) {
    return local.ok
      ? { label: '连接正常', detail: local.message || '刚完成的连接测试通过', tone: 'success', latencyMs }
      : { label: '连接失败', detail: local.message || '连接测试未通过', tone: 'error', latencyMs }
  }
  if (provider.health_status === 'ok') {
    return { label: '最近检测正常', detail: provider.health_summary || provider.health_detail || '后台健康检查正常', tone: 'success', latencyMs }
  }
  if (provider.health_status === 'degraded') {
    return { label: '需要关注', detail: provider.health_summary || provider.health_detail || '最近一次健康检查降级', tone: 'warning', latencyMs }
  }
  if (provider.health_status === 'error') {
    return { label: '最近检测失败', detail: provider.health_summary || provider.health_detail || '最近一次健康检查失败', tone: 'error', latencyMs }
  }
  return { label: '尚未检测', detail: '还没有可用的最近健康结果', tone: 'muted', latencyMs }
}

export interface ProviderRunwayRowProps {
  entry: ProviderRunwayEntry
  health: { ok: boolean; message?: string; latencyMs?: number } | undefined
  expanded: boolean
  isCurrent: boolean
  testing: boolean
  discovering: boolean
  rechecking: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  onMove: (direction: -1 | 1) => void
  onToggleEnabled: () => void
  onTest: () => void
  onToggleExpanded: () => void
  onRecheck: () => void
  onEdit: () => void
  onDiscover: () => void
  onDelete: () => void
}

export function ProviderRunwayRow(props: ProviderRunwayRowProps) {
  const { entry, health, expanded, isCurrent, testing, discovering, rechecking, canMoveUp, canMoveDown } = props
  const { onMove, onToggleEnabled, onTest, onToggleExpanded, onRecheck, onEdit, onDiscover, onDelete } = props
  const p = entry.provider
  const state = runwayHealth(p, health)
  const enabled = p.enabled !== false
  const models = p.models ?? []

  return (
    <article
      role="listitem"
      className={`provider-runway-row${enabled ? '' : ' is-off'}${expanded ? ' is-expanded' : ''}`}
    >
      <div className="provider-runway__order">
        <span className="provider-runway__rank">#{entry.rank}</span>
        <div className="provider-runway__move">
          <button
            type="button"
            aria-label={`上移 ${p.label}`}
            disabled={!canMoveUp}
            onClick={() => onMove(-1)}
          >
            <ArrowUp className="size-3" aria-hidden />
          </button>
          <button
            type="button"
            aria-label={`下移 ${p.label}`}
            disabled={!canMoveDown}
            onClick={() => onMove(1)}
          >
            <ArrowDown className="size-3" aria-hidden />
          </button>
        </div>
      </div>

      <div className="provider-runway__identity">
        <div className="provider-runway__title">
          <h3>{p.label}</h3>
          {isCurrent && <span className="provider-tag is-current">当前模型</span>}
          <span className="provider-tag">{providerKindLabel(p)}</span>
          {p.builtin && <span className="provider-tag">内置</span>}
        </div>
        <p title={p.base_url}>{p.base_url}</p>
        <div className="provider-runway__meta">
          <span>{models.length} 个模型</span>
          <span>{credentialLabel(p)}</span>
          {entry.isLocal && <span>本机地址</span>}
        </div>
      </div>

      <div className="provider-runway__health" data-tone={state.tone}>
        <span className="provider-runway__health-main">
          <StatusDot tone={state.tone} size="md" />
          <strong>{state.label}</strong>
        </span>
        <span>
          {state.latencyMs != null ? `最近延迟 ${Math.round(state.latencyMs)}ms` : state.detail}
        </span>
      </div>

      <div className="provider-runway__actions">
        <label className="provider-runway__switch">
          <span>{enabled ? '启用' : '停用'}</span>
          <Switch checked={enabled} onCheckedChange={() => onToggleEnabled()} aria-label={`启用 ${p.label}`} />
        </label>
        <div>
          <Button variant="ghost" size="xs" disabled={testing} onClick={() => onTest()}>
            {testing ? <Spinner className="size-3" /> : null} 测试
          </Button>
          <Button variant="ghost" size="xs" aria-expanded={expanded} onClick={() => onToggleExpanded()}>
            {expanded ? '收起' : '详情'} <ChevronDown className={expanded ? 'size-3.5 rotate-180 transition-transform duration-base ease-out-quint' : 'size-3.5 transition-transform duration-base ease-out-quint'} aria-hidden />
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="provider-inspector">
          <div className="provider-inspector__fact">
            <span className="nd-eyebrow">连接地址</span>
            <code>{p.base_url}</code>
            <p>{credentialLabel(p)}。Key 经信封加密存储，界面只显示脱敏值。</p>
          </div>
          <div className="provider-inspector__fact" data-tone={state.tone}>
            <span className="nd-eyebrow">最近健康结果</span>
            <strong>{state.label}{state.latencyMs != null ? ` · ${Math.round(state.latencyMs)}ms` : ''}</strong>
            <p>{state.detail}</p>
          </div>
          <div className="provider-inspector__models">
            <span className="nd-eyebrow">模型覆盖 · {models.length}</span>
            {models.length > 0 ? (
              <div>
                {models.slice(0, 12).map((model) => <span key={model} className="cap-tool-chip">{model}</span>)}
                {models.length > 12 && <span className="nd-meta">另有 {models.length - 12} 个</span>}
              </div>
            ) : (
              <p>还没有写入模型列表，可展开下方“拉取模型”或编辑渠道补充。</p>
            )}
          </div>
          <div className="provider-inspector__actions">
            <Button variant="ghost" size="xs" disabled={rechecking} onClick={() => onRecheck()}>
              {rechecking ? <Spinner className="size-3" /> : <CheckCircle2 className="size-3.5" />} 重新检测
            </Button>
            <Button variant="ghost" size="xs" disabled={p.builtin} title={p.builtin ? '内置模型由 Maxma 管理' : '编辑渠道'} onClick={() => onEdit()}>
              编辑
            </Button>
            <Button variant="ghost" size="xs" disabled={discovering || p.builtin} title={p.builtin ? '内置模型的列表由 Maxma 管理' : '拉取模型并写回'} onClick={() => onDiscover()}>
              {discovering ? <Spinner className="size-3" /> : null} 拉取模型
            </Button>
            <Button variant="ghost" size="xs" aria-label="删除渠道" onClick={() => onDelete()} className="text-muted-foreground hover:text-destructive">
              <Trash2 className="size-3.5" /> 删除
            </Button>
          </div>
        </div>
      )}
    </article>
  )
}
