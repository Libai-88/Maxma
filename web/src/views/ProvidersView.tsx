import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Spinner } from '@/components/ui/spinner'
import { StatusDot } from '@/components/ui/status-dot'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { showToast } from '@/lib/toast'
import type { ProviderConfig } from '@/types'
import { ProviderEditDialog } from '@/components/providers/ProviderEditDialog'
import { ArrowDown, ArrowUp, CheckCircle2, ChevronDown, ChevronRight, Cpu, Download, MemoryStick, MonitorCog, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Disclosure, PageFrame, PageHeader, PageSection } from '@/components/layout/PageFrame'
import { useSessionStore } from '@/stores/session'
import type { ModelAuthProvider } from '@/api/modelAuth'
import { getModelSelection } from '@/lib/modelSelection'
import { shortModelName } from '@/lib/modelOptions'
import { useChatStore } from '@/stores/chat'
import { useSetting } from '@/hooks/useSetting'
import { moveProviderId, orderProviderRunway, type ProviderRunwayEntry } from '@/lib/providerRunway'

const PRESETS: Array<{ id: string; label: string; baseUrl: string }> = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com' },
  { id: 'moonshot', label: 'Moonshot', baseUrl: 'https://api.moonshot.cn/v1' },
  { id: 'cerebras', label: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1' },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
  { id: 'mistral', label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1' },
  { id: 'together', label: 'Together', baseUrl: 'https://api.together.xyz/v1' },
  { id: 'fireworks', label: 'Fireworks', baseUrl: 'https://api.fireworks.ai/inference/v1' },
  { id: 'minimax', label: 'MiniMax', baseUrl: 'https://api.minimax.chat/v1' },
  { id: 'novita', label: 'Novita', baseUrl: 'https://api.novita.ai/v3/openai' },
  { id: 'nvidia', label: 'NVIDIA', baseUrl: 'https://integrate.api.nvidia.com/v1' },
  { id: 'x', label: 'xAI', baseUrl: 'https://api.x.ai/v1' },
  { id: 'xiaomimimo', label: 'MiMo', baseUrl: 'https://api.xiaomimimo.com/v1' },
  { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com' },
  // Magpie 本机网关：用户在 magpie 里配好各家订阅/key 后，这里一条就接入全部。
  { id: 'magpie', label: 'Magpie 网关', baseUrl: 'http://127.0.0.1:3425/v1' },
]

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

export default function ProvidersView() {
  const availableModels = useChatStore((s) => s.availableModels)
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const [pluginModels, setPluginModels] = useState<Array<{ provider: string; name: string; displayName?: string }>>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [creating, setCreating] = useState(false)
  const [editingProvider, setEditingProvider] = useState<ProviderConfig | null>(null)
  const [form, setForm] = useState({ label: '', provider_type: 'openai', base_url: PRESETS[0].baseUrl, api_key: '', supports_vision: false })
  const [testing, setTesting] = useState<string | null>(null)
  const [health, setHealth] = useState<Record<string, { ok: boolean; message?: string; latencyMs?: number }>>({})
  const [discovering, setDiscovering] = useState<string | null>(null)
  const [rechecking, setRechecking] = useState<string | null>(null)
  const [modelAuthProviders, setModelAuthProviders] = useState<ModelAuthProvider[]>([])
  const [modelAuthBusy, setModelAuthBusy] = useState<string | null>(null)
  const sessionId = useSessionStore((s) => s.sessionId)
  const [formBusy, setFormBusy] = useState<'test' | 'discover' | null>(null)
  const [formModels, setFormModels] = useState<string[]>([])
  const [pickedModels, setPickedModels] = useState<string[]>([])
  const [hardware, setHardware] = useState<Awaited<ReturnType<typeof api.systemHardware>> | null>(null)
  const [routing, setRouting] = useState<Awaited<ReturnType<typeof api.modelRouting>> | null>(null)
  const [probing, setProbing] = useState(false)
  const [localPreset, setLocalPreset] = useState<'ollama' | 'lmstudio'>('ollama')
  const [localSetupBusy, setLocalSetupBusy] = useState(false)
  // Magpie 本机网关：未安装时给引导，装了但没开时给提示，两者都不阻塞其它渠道。
  const [magpieRunning, setMagpieRunning] = useState<boolean | null>(null)
  const [magpieBusy, setMagpieBusy] = useState(false)
  const [openActions, setOpenActions] = useState<Record<string, boolean>>({})
  // R5：enabledModels 的范围编辑。空数组不是“一个都不选”，而是 pi 的
  // “全部可用”；界面必须把这两层语义说清楚，否则用户会以为清空等于禁用。
  const enabledModelsSetting = useSetting<string[]>('enabledModels', [])
  const [enabledModelsDraft, setEnabledModelsDraft] = useState<string[]>([])
  const [scopeSaving, setScopeSaving] = useState(false)
  const [reordering, setReordering] = useState<string | null>(null)
  const [modelScopeQuery, setModelScopeQuery] = useState('')
  const [expandedModelProviders, setExpandedModelProviders] = useState<Set<string>>(new Set())

  useEffect(() => {
    setEnabledModelsDraft(Array.isArray(enabledModelsSetting) ? enabledModelsSetting : [])
  }, [enabledModelsSetting])

  const modelScopeRows = useMemo(() => {
    const rows: Array<{ key: string; provider: string; model: string; label: string }> = []
    const seen = new Set<string>()
    for (const provider of providers) {
      if (provider.enabled === false) continue
      const providerId = provider.id ?? provider.label
      for (const model of provider.models ?? []) {
        const key = `${providerId}/${model}`
        if (seen.has(key)) continue
        seen.add(key)
        rows.push({ key, provider: providerId, model, label: provider.label })
      }
    }
    for (const model of pluginModels) {
      const key = `${model.provider}/${model.name}`
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({ key, provider: model.provider, model: model.name, label: model.displayName || model.name })
    }
    return rows
  }, [pluginModels, providers])

  // R5：模型范围可能有数百个条目。按渠道分组并提供搜索，默认折叠；搜索时
  // 自动展开命中的渠道，避免用户为了找一个模型滚 200 多行。
  const modelScopeGroups = useMemo(() => {
    const groups = new Map<string, { provider: string; label: string; rows: typeof modelScopeRows }>()
    for (const row of modelScopeRows) {
      const group = groups.get(row.provider)
      if (group) group.rows.push(row)
      else groups.set(row.provider, { provider: row.provider, label: row.label, rows: [row] })
    }
    return [...groups.values()]
  }, [modelScopeRows])

  const filteredModelScopeGroups = useMemo(() => {
    const query = modelScopeQuery.trim().toLowerCase()
    if (!query) return modelScopeGroups
    return modelScopeGroups
      .map((group) => ({
        ...group,
        rows: group.rows.filter((row) =>
          `${row.provider}/${row.model} ${group.label}`.toLowerCase().includes(query),
        ),
      }))
      .filter((group) => group.rows.length > 0)
  }, [modelScopeGroups, modelScopeQuery])

  const toggleModelProvider = (provider: string) => {
    setExpandedModelProviders((current) => {
      const next = new Set(current)
      if (next.has(provider)) next.delete(provider)
      else next.add(provider)
      return next
    })
  }

  const toggleModelScope = (key: string) => {
    const next = enabledModelsDraft.includes(key)
      ? enabledModelsDraft.filter((item) => item !== key)
      : [...enabledModelsDraft, key]
    setEnabledModelsDraft(next)
    setScopeSaving(true)
    void api.setSetting('enabledModels', next)
      .then(() => {
        window.dispatchEvent(new CustomEvent('maxma:setting-changed', {
          detail: { key: 'enabledModels', value: next },
        }))
      })
      .catch((error) => {
        setEnabledModelsDraft(enabledModelsDraft)
        showToast('保存模型范围失败：' + (error instanceof Error ? error.message : String(error)), 'error')
      })
      .finally(() => setScopeSaving(false))
  }

  // 渠道列表先出来，插件模型和硬件探测在后台补齐。旧实现把三条网络请求串成
  // 一个 loading；只要插件服务慢，整页就只剩一个转圈，用户既看不到渠道也不能操作。
  const loadAux = useCallback(async () => {
    const models = await api.listPluginModels('codearts-auth').catch(() => ({ providers: [] }))
    const flat = (('providers' in models ? models.providers : []) as Array<{ id: string; name: string; models: Array<{ id: string; name?: string }> }>)
      .flatMap((p) => (p.models ?? []).map((m) => ({ provider: p.id, name: m.id, displayName: m.name })))
    setPluginModels(flat)
    const [probe, route] = await Promise.all([
      api.systemHardware().catch(() => null),
      api.modelRouting().catch(() => null),
    ])
    setHardware(probe)
    setRouting(route)
  }, [])

  const load = useCallback(async (withAux = true) => {
    setLoading(true)
    try {
      const res = await api.listProviders()
      setProviders(res.providers ?? [])
      setLoadError('')
      void api.magpieStatus().then((r) => setMagpieRunning(r.running)).catch(() => setMagpieRunning(false))
      if (withAux) void loadAux()
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
      showToast('读取模型渠道失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setLoading(false) }
  }, [loadAux])

  useEffect(() => { void load() }, [load])

  const loadModelAuth = useCallback(async () => {
    if (!sessionId) {
      setModelAuthProviders([])
      return
    }
    try {
      const res = await api.listModelAuthProviders(sessionId)
      setModelAuthProviders(res.providers ?? [])
    } catch {
      // 没有活跃会话/引擎未就绪时静默：这是附加登录面，不影响自定义渠道主流程。
      setModelAuthProviders([])
    }
  }, [sessionId])

  useEffect(() => { void loadModelAuth() }, [loadModelAuth])

  const markModelAuth = (providerId: string, configured: boolean, usingOauth: boolean) => {
    setModelAuthProviders((prev) => prev.map((p) => (
      p.id === providerId
        ? { ...p, configured, using_oauth: usingOauth, auth_status: { configured } }
        : p
    )))
  }

  const loginModelAuth = async (provider: ModelAuthProvider) => {
    if (!sessionId) { showToast('请先打开一个会话，再登录内置模型', 'error'); return }
    setModelAuthBusy(provider.id)
    try {
      await api.loginModelProvider(sessionId, provider.id, 'oauth')
      showToast(`已登录 ${provider.name}`)
      await loadModelAuth()
      // 登录/退出后立刻再读 ModelRuntime 可能还是旧快照；动作已经成功，
      // 先把按钮收敛，避免界面显示“未登录”而用户重复点。
      markModelAuth(provider.id, true, true)
    } catch (e) {
      showToast('登录失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setModelAuthBusy(null) }
  }

  const logoutModelAuth = async (provider: ModelAuthProvider) => {
    if (!sessionId) return
    setModelAuthBusy(provider.id)
    try {
      await api.logoutModelProvider(sessionId, provider.id)
      showToast(`已退出 ${provider.name}`)
      await loadModelAuth()
      markModelAuth(provider.id, false, false)
    } catch (e) {
      showToast('退出失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setModelAuthBusy(null) }
  }

  const refreshHardware = async () => {
    setProbing(true)
    try {
      const [probe, route] = await Promise.all([api.systemHardware(true), api.modelRouting(true)])
      setHardware(probe)
      setRouting(route)
    } catch (e) {
      showToast('硬件探测失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setProbing(false) }
  }

  const setupLocalModel = async () => {
    setLocalSetupBusy(true)
    try {
      const res = await api.setupLocalProvider({ preset: localPreset })
      const count = res.models.length
      showToast(`${res.created ? '已接入' : '已更新'} ${res.provider.label}${count ? `，发现 ${count} 个模型` : ''}`)
      await load(false)
      await refreshHardware()
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      const extra = message.includes('未检测到本机模型服务')
        ? (localPreset === 'lmstudio' ? '；请先在 LM Studio 打开 Local Server（端口 1234）' : '；请先启动 Ollama（端口 11434）')
        : ''
      showToast(message + extra, 'error')
    } finally { setLocalSetupBusy(false) }
  }

  /** Magpie 同步：未注入时后端会补探测注入，所以这也是「重新检测」的入口。 */
  const syncMagpie = async () => {
    setMagpieBusy(true)
    try {
      const res = await api.syncMagpieModels()
      if (res.synced) showToast(`已接入 Magpie，${res.models.length} 个模型`)
      else showToast(res.detail || '未检测到 Magpie 网关', 'warning')
      await load(false)
    } catch (e) {
      showToast('同步 Magpie 失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setMagpieBusy(false) }
  }

  const createProvider = async () => {
    if (!form.label.trim() || !form.api_key.trim()) { showToast('请填写名称与 API Key', 'warning'); return }
    setCreating(true)
    try {
      await api.createProvider({ label: form.label.trim(), provider_type: form.provider_type, base_url: form.base_url, api_key: form.api_key, supports_vision: form.supports_vision, ...(pickedModels.length ? { models: pickedModels } : {}) } as Partial<ProviderConfig>)
      showToast('已添加渠道')
      setForm({ label: '', provider_type: 'openai', base_url: PRESETS[0].baseUrl, api_key: '', supports_vision: false })
      setFormModels([]); setPickedModels([])
      await load()
    } catch (e) {
      showToast('添加失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setCreating(false) }
  }

  const testProvider = async (id: string) => {
    setTesting(id)
    try {
      // 用已保存的 Key 测（旧实现如此；表单里的「测试连接」才测输入的 Key）
      const res = await api.testExistingProvider(id)
      setHealth((h) => ({ ...h, [id]: { ok: res.status === 'ok', message: res.detail ?? undefined, latencyMs: res.latency_ms ?? undefined } }))
    } catch (e) {
      setHealth((h) => ({ ...h, [id]: { ok: false, message: e instanceof Error ? e.message : String(e) } }))
    } finally { setTesting(null) }
  }

  const discoverForExisting = async (p: ProviderConfig) => {
    const pid = p.id ?? p.label
    setDiscovering(pid)
    try {
      const res = await api.discoverModelsForExisting(pid)
      if (res.models?.length) {
        await api.updateProvider(pid, { models: res.models })
        showToast(`已拉取 ${res.models.length} 个模型并写回该渠道`)
        await load()
      } else {
        showToast('该渠道没有可用模型', 'warning')
      }
    } catch (e) {
      showToast('拉取模型失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setDiscovering(null) }
  }

  const recheckHealth = async (p: ProviderConfig) => {
    const pid = p.id ?? p.label
    setRechecking(pid)
    try {
      const res = await api.checkProviderHealth(pid)
      setHealth((h) => ({ ...h, [pid]: { ok: res.status === 'ok', message: res.detail ?? res.summary ?? undefined, latencyMs: res.latency_ms ?? undefined } }))
      await load()
    } catch (e) {
      showToast('检测失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setRechecking(null) }
  }

  // 表单级：用输入的 Key 测连接 / 拉取模型（不落库）
  const testFormConnection = async () => {
    if (!form.api_key.trim()) { showToast('请先填写 API Key', 'warning'); return }
    setFormBusy('test')
    try {
      const res = await api.testConnection({ api_key: form.api_key, base_url: form.base_url, provider_type: form.provider_type })
      showToast(res.status === 'ok' ? '连接正常' : `连接失败：${res.detail ?? '未知原因'}`, res.status === 'ok' ? 'success' : 'error')
    } catch (e) {
      showToast('测试失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setFormBusy(null) }
  }

  const discoverForForm = async () => {
    if (!form.api_key.trim()) { showToast('请先填写 API Key', 'warning'); return }
    setFormBusy('discover')
    try {
      const res = await api.discoverModels({ api_key: form.api_key, base_url: form.base_url, provider_type: form.provider_type })
      setFormModels(res.models ?? [])
      setPickedModels(res.models ?? [])
      showToast(`发现 ${res.models?.length ?? 0} 个模型（默认全选）`)
    } catch (e) {
      showToast('拉取模型失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setFormBusy(null) }
  }

  const toggleProvider = async (p: ProviderConfig) => {
    try {
      await api.updateProvider(p.id ?? p.label, { enabled: !p.enabled })
      await load()
    } catch (e) {
      showToast('切换失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  const removeProvider = async (id: string) => {
    if (!await confirmAction({ message: '确定删除该模型渠道？此操作不可撤销。', danger: true, confirmText: '删除' })) return
    try {
      await api.deleteProvider(id)
      await load()
    } catch (e) {
      showToast('删除失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  const toggleActions = (pid: string) => setOpenActions((state) => ({ ...state, [pid]: !state[pid] }))

  const runway = useMemo(() => orderProviderRunway(providers), [providers])
  const enabledRunway = useMemo(() => runway.filter((entry) => entry.provider.enabled !== false), [runway])

  const moveProvider = async (provider: ProviderConfig, direction: -1 | 1) => {
    const pid = provider.id ?? provider.label
    const ids = runway.map((entry) => entry.provider.id ?? entry.provider.label)
    const next = moveProviderId(ids, pid, direction)
    if (!next || reordering) return
    setReordering(pid)
    try {
      const result = await api.reorderProviders(next)
      setProviders(result.providers ?? [])
      showToast(direction < 0 ? `已将 ${provider.label} 上移` : `已将 ${provider.label} 下移`)
    } catch (error) {
      showToast('调整渠道顺序失败：' + (error instanceof Error ? error.message : String(error)), 'error')
    } finally {
      setReordering(null)
    }
  }

  const selection = getModelSelection()
  const providerId = selection.providerId || availableModels[0]?.provider
  const modelName = selection.modelName || availableModels[0]?.name
  const selected = modelScopeRows.find((row) => row.provider === providerId && row.model === modelName)
  const current = availableModels.find((item) => item.provider === providerId && item.name === modelName)
  const currentName = current?.displayName || shortModelName(modelName ?? '')
  const loggedInCount = modelAuthProviders.filter((provider) => provider.using_oauth).length

  return (
    <PageFrame>
      <PageHeader
        title="模型"
        description={current || selected ? '当前模型 · ' + currentName + '（' + (current?.providerLabel || selected?.label || providerId) + '）' : '在对话输入框下方选择模型。'}
        actions={
          <>
            {!loading ? <span className="nd-meta">{providers.length} 个渠道 · {pluginModels.length} 个插件模型</span> : null}
            <Button variant="ghost" size="sm" onClick={() => void load()}><RefreshCw /> 刷新</Button>
          </>
        }
      />

      {loading ? (
        <div role="status" className="flex items-center justify-center gap-2 py-16 text-meta text-muted-foreground"><Spinner />正在读取模型…</div>
      ) : (
        <>
          <PageSection
            title="已接入渠道"
            description="渠道按优先级参与路由；关闭只会停用，不会删除配置。"
            actions={<span className="nd-meta">{providers.filter((p) => p.enabled !== false).length} 个启用</span>}
          >
            {loadError ? (
              <div className="provider-state-panel">
                <p className="font-heading text-section text-foreground">读取渠道失败</p>
                <p className="mt-2 text-body text-muted-foreground">{loadError}</p>
                <Button className="mt-3" variant="outline" onClick={() => void load()}>重试</Button>
              </div>
            ) : providers.length === 0 ? (
              <div className="provider-state-panel provider-state-panel--empty">
                <span className="nd-eyebrow">从第一条路线开始</span>
                <p className="mt-2 font-heading text-section text-foreground">尚未配置任何渠道。</p>
                <p className="mt-2 max-w-[64ch] text-body leading-relaxed text-muted-foreground">
                  可以填写云端 API Key、使用 OAuth 登录，也可以探测本机 Ollama、LM Studio 或同步 Magpie。
                </p>
                <Button
                  className="mt-4"
                  size="sm"
                  onClick={() => document.getElementById('add-model')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                >
                  查看接入方式
                </Button>
              </div>
            ) : (
              <>
                <div className="provider-route-strip" aria-label="渠道优先顺序">
                  <div className="provider-route-strip__head">
                    <span className="nd-eyebrow">渠道优先顺序</span>
                    <p>
                      列表顺序同时决定本地模型故障时的回退遍历顺序。Maxma 会先尝试有凭据的云端渠道，再尝试其他本机服务。
                    </p>
                  </div>
                  {enabledRunway.length > 0 ? (
                    <div className="provider-route-strip__track">
                      {enabledRunway.slice(0, 5).map((entry, index) => {
                        const provider = entry.provider
                        const isCurrent = provider.id === providerId
                        return (
                          <div key={provider.id ?? provider.label} className="provider-route-stop" data-current={isCurrent || undefined}>
                            <span className="provider-route-stop__node" aria-hidden>{index + 1}</span>
                            <span className="provider-route-stop__copy">
                              <strong>{provider.label}</strong>
                              <small>{isCurrent ? '当前模型' : entry.isLocal ? '本机后备' : '云端后备'}</small>
                            </span>
                          </div>
                        )
                      })}
                      {enabledRunway.length > 5 && (
                        <span className="provider-route-strip__more">+{enabledRunway.length - 5}</span>
                      )}
                    </div>
                  ) : (
                    <p className="provider-route-strip__none">所有渠道均已停用，启用后才会形成路由顺序。</p>
                  )}
                </div>

                <div className="provider-runway" role="list" aria-label="模型渠道">
                  {runway.map((entry: ProviderRunwayEntry) => {
                    const p = entry.provider
                    const pid = p.id ?? p.label
                    const state = runwayHealth(p, health[pid])
                    const expanded = Boolean(openActions[pid])
                    const isCurrent = p.id === providerId
                    const enabled = p.enabled !== false
                    const models = p.models ?? []
                    return (
                      <article
                        key={pid}
                        role="listitem"
                        className={`provider-runway-row${enabled ? '' : ' is-off'}${expanded ? ' is-expanded' : ''}`}
                      >
                        <div className="provider-runway__order">
                          <span className="provider-runway__rank">#{entry.rank}</span>
                          <div className="provider-runway__move">
                            <button
                              type="button"
                              aria-label={`上移 ${p.label}`}
                              disabled={entry.rank === 1 || Boolean(reordering)}
                              onClick={() => void moveProvider(p, -1)}
                            >
                              <ArrowUp className="size-3" aria-hidden />
                            </button>
                            <button
                              type="button"
                              aria-label={`下移 ${p.label}`}
                              disabled={entry.rank === runway.length || Boolean(reordering)}
                              onClick={() => void moveProvider(p, 1)}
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
                            <Switch checked={enabled} onCheckedChange={() => void toggleProvider(p)} aria-label={`启用 ${p.label}`} />
                          </label>
                          <div>
                            <Button variant="ghost" size="xs" disabled={testing === pid} onClick={() => void testProvider(pid)}>
                              {testing === pid ? <Spinner className="size-3" /> : null} 测试
                            </Button>
                            <Button variant="ghost" size="xs" aria-expanded={expanded} onClick={() => toggleActions(pid)}>
                              {expanded ? '收起' : '详情'} <ChevronDown className={expanded ? 'size-3.5 rotate-180 transition-transform' : 'size-3.5 transition-transform'} aria-hidden />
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
                              <Button variant="ghost" size="xs" disabled={rechecking === pid} onClick={() => void recheckHealth(p)}>
                                {rechecking === pid ? <Spinner className="size-3" /> : <CheckCircle2 className="size-3.5" />} 重新检测
                              </Button>
                              <Button variant="ghost" size="xs" disabled={p.builtin} title={p.builtin ? '内置模型由 Maxma 管理' : '编辑渠道'} onClick={() => setEditingProvider(p)}>
                                编辑
                              </Button>
                              <Button variant="ghost" size="xs" disabled={discovering === pid || p.builtin} title={p.builtin ? '内置模型的列表由 Maxma 管理' : '拉取模型并写回'} onClick={() => void discoverForExisting(p)}>
                                {discovering === pid ? <Spinner className="size-3" /> : null} 拉取模型
                              </Button>
                              <Button variant="ghost" size="xs" aria-label="删除渠道" onClick={() => void removeProvider(pid)} className="text-muted-foreground hover:text-destructive">
                                <Trash2 className="size-3.5" /> 删除
                              </Button>
                            </div>
                          </div>
                        )}
                      </article>
                    )
                  })}
                </div>
              </>
            )}
          </PageSection>

          <PageSection id="add-model" title="添加模型">
            <div className="flex flex-col gap-2.5">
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
                  <Button variant="outline" size="sm" disabled={magpieBusy} onClick={() => void syncMagpie()}>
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
                    onChange={(e) => setLocalPreset(e.target.value === 'lmstudio' ? 'lmstudio' : 'ollama')}
                    className="border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-caption text-foreground outline-none focus-visible:border-brand"
                  >
                    <option value="ollama">Ollama（127.0.0.1:11434）</option>
                    <option value="lmstudio">LM Studio（127.0.0.1:1234）</option>
                  </select>
                  <Button variant="outline" size="sm" disabled={localSetupBusy} onClick={() => void setupLocalModel()}>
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

              <Disclosure title="添加自定义渠道" summary={`${PRESETS.length} 个预设 · OpenAI 兼容 / Anthropic；Key 只存加密信封`}>
                <div className="mb-4 flex flex-wrap border-b border-[var(--nd-rule)]">
                  {PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, provider_type: preset.id, base_url: preset.baseUrl }))}
                      className={`border-b-2 px-2.5 py-1.5 font-mono text-micro transition-colors duration-fast ease-standard ${form.provider_type === preset.id ? 'border-brand text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="text-meta text-muted-foreground">名称
                    <Input className="mt-1" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="我的渠道" />
                  </label>
                  <label className="text-meta text-muted-foreground">Base URL
                    <Input className="mt-1" value={form.base_url} onChange={(e) => setForm({ ...form, base_url: e.target.value })} />
                  </label>
                  <label className="text-meta text-muted-foreground sm:col-span-2">API Key
                    <Input className="mt-1" type="password" value={form.api_key} onChange={(e) => setForm({ ...form, api_key: e.target.value })} placeholder="sk-…（本地服务可留空）" />
                  </label>
                  <label className="flex items-center justify-between gap-2 text-meta text-muted-foreground sm:col-span-2">
                    <span>该渠道的模型支持图片输入<span className="ml-1 opacity-70">（开启后图片附件会作为 pi 原生 ImageContent 发送）</span></span>
                    <Switch checked={form.supports_vision} onCheckedChange={(v) => setForm({ ...form, supports_vision: v })} aria-label="支持图片输入" />
                  </label>
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--nd-rule)] pt-3">
                  <p className="font-mono text-micro text-muted-foreground">Key 经信封加密存储，界面只显示脱敏值。</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="ghost" size="sm" disabled={formBusy !== null} onClick={() => void testFormConnection()}>
                      {formBusy === 'test' ? <Spinner className="size-3" /> : null} 测试连接
                    </Button>
                    <Button variant="ghost" size="sm" disabled={formBusy !== null} onClick={() => void discoverForForm()}>
                      {formBusy === 'discover' ? <Spinner className="size-3" /> : null} 拉取模型
                    </Button>
                    <Button size="sm" disabled={creating} onClick={() => void createProvider()}>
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
                            onClick={() => setPickedModels((prev) => (on ? prev.filter((x) => x !== m) : [...prev, m]))}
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
            </div>
          </PageSection>

          {modelAuthProviders.length > 0 && (
            <Disclosure title="OAuth 登录" summary={loggedInCount + ' 个已登录'}>
            <PageSection
              title="授权渠道"
              description="直接走 pi 官方 ModelRuntime 登录与凭据存储；授权过程会使用当前会话的对话框。"
              actions={<span className="nd-meta">{loggedInCount} 个已登录</span>}
            >
              <div className="grid gap-px overflow-hidden rounded-md border border-[var(--nd-rule)] bg-[var(--nd-rule)]">
                {modelAuthProviders.map((provider) => (
                  <div key={provider.id} className="flex flex-wrap items-center gap-3 bg-[var(--nd-paper)] px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-ui font-medium text-foreground">{provider.name}</span>
                        <span className="font-mono text-micro text-muted-foreground">{provider.id}</span>
                        {provider.subscription && <span className="nd-badge">订阅</span>}
                      </div>
                      <p className="mt-0.5 font-mono text-micro text-muted-foreground">{provider.oauth_name}</p>
                    </div>
                    <span className={`nd-badge ${provider.configured ? 'text-success' : 'text-muted-foreground'}`}>
                      {provider.configured ? (provider.using_oauth ? 'OAuth 已登录' : '已配置') : '未登录'}
                    </span>
                    {provider.using_oauth ? (
                      <Button size="xs" variant="ghost" disabled={modelAuthBusy === provider.id} onClick={() => void logoutModelAuth(provider)}>
                        {modelAuthBusy === provider.id ? <Spinner className="size-3" /> : null} 退出
                      </Button>
                    ) : (
                      <Button size="xs" variant="outline" disabled={modelAuthBusy === provider.id || !sessionId} onClick={() => void loginModelAuth(provider)}>
                        {modelAuthBusy === provider.id ? <Spinner className="size-3" /> : null} {provider.configured ? '改用 OAuth 登录' : provider.login_label}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
              {!sessionId && <p className="mt-2 font-mono text-micro text-muted-foreground">先打开一个会话，才能驱动该会话的 ModelRuntime 登录。</p>}
            </PageSection>
            </Disclosure>
          )}
          <Disclosure title="高级设置" summary="本机运行能力与模型范围">
          {hardware && (
            <section className="rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-heading text-section font-medium text-foreground">本机运行能力</h2>
                  <p className="mt-1 max-w-[64ch] text-meta leading-relaxed text-muted-foreground">
                    {routing?.recommended
                      ? <>建议优先 <span className="text-foreground">{routing.recommended.model}</span>（{routing.recommended.providerLabel}）— {routing.recommended.reason}</>
                      : '还没有足够信息给出本地模型建议；重新探测硬件后再看。'}
                  </p>
                </div>
                <Button variant="ghost" size="sm" disabled={probing} onClick={() => void refreshHardware()}>
                  {probing ? <Spinner className="size-3" /> : <RefreshCw className="size-3.5" />} 重新探测
                </Button>
              </div>
              <div className="mt-3 grid gap-px overflow-hidden rounded-md border border-[var(--nd-rule)] bg-[var(--nd-rule)] md:grid-cols-3">
                <div className="flex items-center gap-2 bg-[var(--nd-paper-sunken)] px-3 py-2.5 font-mono text-micro text-muted-foreground"><Cpu className="size-3.5" /> {hardware.cpuModel} · {hardware.cpuCores} 线程</div>
                <div className="flex items-center gap-2 bg-[var(--nd-paper-sunken)] px-3 py-2.5 font-mono text-micro text-muted-foreground"><MemoryStick className="size-3.5" /> {(hardware.memoryTotalBytes / 1024 ** 3).toFixed(1)} GB · 可用 {(hardware.memoryFreeBytes / 1024 ** 3).toFixed(1)} GB</div>
                <div className="flex items-center gap-2 bg-[var(--nd-paper-sunken)] px-3 py-2.5 font-mono text-micro text-muted-foreground"><MonitorCog className="size-3.5" /> {hardware.gpus.length > 0 ? hardware.gpus.map((gpu) => `${gpu.name}${gpu.memoryBytes ? ` ${(gpu.memoryBytes / 1024 ** 3).toFixed(1)}GB` : ''}`).join(' / ') : '未识别到独显'}</div>
              </div>
              {hardware.warnings.length > 0 && <p className="mt-3 font-mono text-micro leading-relaxed text-muted-foreground">{hardware.warnings.join('；')}</p>}
            </section>
          )}

          <PageSection
            title="模型范围"
            description="勾选后，输入框的“下一个模型”只在这个范围内循环；不勾任何模型 = 全部可用。范围对新会话生效，当前会话点旁边的切换按钮也会使用最新范围。"
            actions={<span className="nd-meta">{scopeSaving ? '保存中…' : enabledModelsDraft.length > 0 ? `已选 ${enabledModelsDraft.length} 个` : '全部可用'}</span>}
          >
            {modelScopeRows.length === 0 ? (
              <p className="rounded-md border border-[var(--nd-rule)] bg-[var(--nd-paper)] px-4 py-5 text-body text-muted-foreground">
                还没有可选模型；先添加渠道或拉取模型后再设置范围。
              </p>
            ) : (
              <div className="overflow-hidden rounded-md border border-[var(--nd-rule)] bg-[var(--nd-paper)]">
                <div className="flex flex-col gap-2 border-b border-[var(--nd-rule)] p-2 sm:flex-row">
                  <Input
                    value={modelScopeQuery}
                    onChange={(event) => setModelScopeQuery(event.target.value)}
                    placeholder="搜索模型或渠道…"
                    aria-label="搜索模型范围"
                    className="h-8"
                  />
                  {modelScopeQuery.trim() === '' && (
                    <Button
                      variant="ghost"
                      size="xs"
                      className="shrink-0"
                      onClick={() => {
                        const allExpanded = modelScopeGroups.every((group) => expandedModelProviders.has(group.provider))
                        setExpandedModelProviders(allExpanded
                          ? new Set()
                          : new Set(modelScopeGroups.map((group) => group.provider)))
                      }}
                    >
                      {modelScopeGroups.every((group) => expandedModelProviders.has(group.provider)) ? '收起全部' : '展开全部'}
                    </Button>
                  )}
                </div>
                <div className="max-h-80 overflow-y-auto">
                  {filteredModelScopeGroups.length === 0 ? (
                    <div className="px-3 py-6 text-center text-meta text-muted-foreground">没有匹配的模型</div>
                  ) : filteredModelScopeGroups.map((group) => {
                    // 搜索时强制展开，避免“搜到了却藏在折叠组里”。
                    const expanded = modelScopeQuery.trim() !== '' || expandedModelProviders.has(group.provider)
                    const selected = group.rows.filter((row) => enabledModelsDraft.includes(row.key)).length
                    return (
                      <div key={group.provider}>
                        <button
                          type="button"
                          className="flex w-full items-center gap-2 border-b border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-3 py-2 text-left hover:bg-[var(--nd-paper)]"
                          aria-expanded={expanded}
                          onClick={() => toggleModelProvider(group.provider)}
                        >
                          {expanded
                            ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                            : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
                          <span className="min-w-0 flex-1 truncate font-mono text-micro text-foreground">{group.label} · {group.provider}</span>
                          <span className="font-mono text-micro text-muted-foreground">
                            {selected > 0 ? `已选 ${selected} / ` : ''}{group.rows.length}
                          </span>
                        </button>
                        {expanded && group.rows.map((row) => {
                          const checked = enabledModelsDraft.includes(row.key)
                          return (
                            <label
                              key={row.key}
                              className="flex cursor-pointer items-center gap-3 border-b border-[var(--nd-rule)] px-3 py-2.5 pl-8 last:border-b-0 hover:bg-[var(--nd-paper-sunken)]"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleModelScope(row.key)}
                                className="size-3.5 accent-[var(--nd-accent)]"
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-ui text-foreground">{row.model}</span>
                                <span className="mt-0.5 block truncate font-mono text-micro text-muted-foreground">{row.provider} · {row.label}</span>
                              </span>
                            </label>
                          )
                        })}
                      </div>
                    )
                  })}
                </div>
                {enabledModelsDraft.length > 0 && (
                  <div className="flex items-center justify-between gap-3 border-t border-[var(--nd-rule)] px-3 py-2">
                    <span className="font-mono text-micro text-muted-foreground">清空后恢复“全部可用”，不是禁用。</span>
                    <Button variant="ghost" size="xs" disabled={scopeSaving} onClick={() => {
                      setEnabledModelsDraft([])
                      setScopeSaving(true)
                      void api.setSetting('enabledModels', [])
                        .then(() => window.dispatchEvent(new CustomEvent('maxma:setting-changed', { detail: { key: 'enabledModels', value: [] } })))
                        .catch((error) => showToast('清空模型范围失败：' + (error instanceof Error ? error.message : String(error)), 'error'))
                        .finally(() => setScopeSaving(false))
                    }}>清空范围</Button>
                  </div>
                )}
              </div>
            )}
          </PageSection>

          </Disclosure>

          <p className="mt-8 font-mono text-micro text-muted-foreground">
            模型不可用？<Link to="/help" className="text-foreground underline underline-offset-4">查看帮助</Link>
          </p>
          <ProviderEditDialog
            provider={editingProvider}
            onOpenChange={(open) => { if (!open) setEditingProvider(null) }}
            onSaved={() => load(false)}
          />
        </>
      )}
    </PageFrame>
  )
}
