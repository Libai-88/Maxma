import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Spinner } from '@/components/ui/spinner'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { showToast } from '@/lib/toast'
import type { ProviderConfig } from '@/types'
import { Trash2, Plus, RefreshCw, CheckCircle2, XCircle, Cpu, MemoryStick, MonitorCog, Download } from 'lucide-react'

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
]

export default function ProvidersView() {
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const [pluginModels, setPluginModels] = useState<Array<{ provider: string; name: string; displayName?: string }>>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState({ label: '', provider_type: 'openai', base_url: PRESETS[0].baseUrl, api_key: '', reasoning: false })
  const [testing, setTesting] = useState<string | null>(null)
  const [health, setHealth] = useState<Record<string, { ok: boolean; message?: string }>>({})
  const [discovering, setDiscovering] = useState<string | null>(null)
  const [rechecking, setRechecking] = useState<string | null>(null)
  const [formBusy, setFormBusy] = useState<'test' | 'discover' | null>(null)
  const [formModels, setFormModels] = useState<string[]>([])
  const [pickedModels, setPickedModels] = useState<string[]>([])
  const [hardware, setHardware] = useState<Awaited<ReturnType<typeof api.systemHardware>> | null>(null)
  const [routing, setRouting] = useState<Awaited<ReturnType<typeof api.modelRouting>> | null>(null)
  const [probing, setProbing] = useState(false)
  const [localPreset, setLocalPreset] = useState<'ollama' | 'lmstudio'>('ollama')
  const [localSetupBusy, setLocalSetupBusy] = useState(false)

  const load = async () => {
    setLoading(true)
    try {
      const res = await api.listProviders()
      setProviders(res.providers ?? [])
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
    } finally { setLoading(false) }
  }

  useEffect(() => { void load() }, [])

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
      await load()
      await refreshHardware()
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      const extra = message.includes('未检测到本机模型服务')
        ? (localPreset === 'lmstudio' ? '；请先在 LM Studio 打开 Local Server（端口 1234）' : '；请先启动 Ollama（端口 11434）')
        : ''
      showToast(message + extra, 'error')
    } finally { setLocalSetupBusy(false) }
  }

  const createProvider = async () => {
    if (!form.label.trim() || !form.api_key.trim()) { showToast('请填写名称与 API Key', 'warning'); return }
    setCreating(true)
    try {
      await api.createProvider({ label: form.label.trim(), provider_type: form.provider_type, base_url: form.base_url, api_key: form.api_key, reasoning: form.reasoning, ...(pickedModels.length ? { models: pickedModels } : {}) } as Partial<ProviderConfig>)
      showToast('已添加渠道')
      setForm({ label: '', provider_type: 'openai', base_url: PRESETS[0].baseUrl, api_key: '', reasoning: false })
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
      setHealth((h) => ({ ...h, [id]: { ok: res.status === 'ok', message: res.detail ?? undefined } }))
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
      setHealth((h) => ({ ...h, [pid]: { ok: res.status === 'ok', message: res.detail ?? res.summary ?? undefined } }))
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

  return (
    <div className="app-scroll mx-auto w-full max-w-3xl px-6 py-6">
      <header className="mb-5 flex items-start justify-between gap-4 border-b border-[var(--nd-rule-strong)] pb-4">
        <div>
          <span className="nd-eyebrow">models / providers</span>
          <h2 className="nd-title">模型提供商</h2>
          <p className="nd-prose mt-1 max-w-[64ch]">配置 API Key 或使用内置免费通道；Ollama 等本地服务无需 Key。</p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void load()}><RefreshCw /> 刷新</Button>
      </header>

      {loading ? (
        <div className="flex justify-center py-16"><Spinner /></div>
      ) : (
        <>
          {hardware && (
            <section className="mb-6 border-b border-[var(--nd-rule)] pb-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="nd-section-title border-0 pb-0">本机运行能力</div>
                  <span className="nd-count">03</span>
                </div>
                <Button variant="ghost" size="sm" disabled={probing} onClick={() => void refreshHardware()}>
                  {probing ? <Spinner className="size-3" /> : <RefreshCw className="size-3.5" />} 重新探测
                </Button>
              </div>
              <div className="grid grid-cols-1 gap-px border-y border-[var(--nd-rule)] bg-[var(--nd-rule)] lg:grid-cols-3">
                <div className="flex items-center gap-2 bg-[var(--nd-paper)] px-3 py-2.5 font-mono text-micro text-muted-foreground"><Cpu className="size-3.5" /> {hardware.cpuModel} · {hardware.cpuCores} 线程</div>
                <div className="flex items-center gap-2 bg-[var(--nd-paper)] px-3 py-2.5 font-mono text-micro text-muted-foreground"><MemoryStick className="size-3.5" /> {(hardware.memoryTotalBytes / 1024 ** 3).toFixed(1)} GB 内存 · 可用 {(hardware.memoryFreeBytes / 1024 ** 3).toFixed(1)} GB</div>
                <div className="flex items-center gap-2 bg-[var(--nd-paper)] px-3 py-2.5 font-mono text-micro text-muted-foreground"><MonitorCog className="size-3.5" /> {hardware.gpus.length > 0 ? hardware.gpus.map((gpu) => `${gpu.name}${gpu.memoryBytes ? ` ${(gpu.memoryBytes / 1024 ** 3).toFixed(1)}GB` : ''}`).join(' / ') : '未识别到独显'}</div>
              </div>
              {routing?.recommended && (
                <p className="mt-3 border-l-2 border-brand py-1 pl-3 text-meta text-muted-foreground">
                  建议优先：<span className="text-foreground">{routing.recommended.model}</span>（{routing.recommended.providerLabel}）— {routing.recommended.reason}
                </p>
              )}
              {hardware.warnings.length > 0 && <p className="mt-2 font-mono text-micro text-muted-foreground">{hardware.warnings.join('；')}</p>}
              {routing && routing.notes.length > 0 && <p className="mt-1 font-mono text-micro text-muted-foreground">{routing.notes[0]}</p>}
            </section>
          )}

          <section className="mb-6 border-y border-[var(--nd-rule)] py-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="nd-section-title border-0 pb-0">本地模型一键接入</div>
              <span className="font-mono text-micro text-muted-foreground">无需 API Key</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={localPreset}
                disabled={localSetupBusy}
                onChange={(e) => setLocalPreset(e.target.value === 'lmstudio' ? 'lmstudio' : 'ollama')}
                className="border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-micro text-foreground outline-none focus-visible:border-brand"
              >
                <option value="ollama">Ollama（127.0.0.1:11434）</option>
                <option value="lmstudio">LM Studio（127.0.0.1:1234）</option>
              </select>
              <Button variant="outline" size="sm" disabled={localSetupBusy} onClick={() => void setupLocalModel()}>
                {localSetupBusy ? <Spinner className="size-3" /> : <Download className="size-3.5" />} 探测并接入
              </Button>
            </div>
            <p className="mt-2 text-meta text-muted-foreground">
              只探测本机服务；可达且有模型时才写入渠道，连不上不会留下死配置。接入后本地推理成本为 0，失败会自动切到下一个有凭据的渠道。
            </p>
          </section>

          <section className="flex flex-col border-t border-[var(--nd-rule-strong)]">
            {providers.map((p) => {
              const pid = p.id ?? p.label
              const st = health[pid]
              return (
                <div key={pid} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--nd-rule)] py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className={st ? (st.ok ? 'size-1.5 shrink-0 rounded-full bg-status-done' : 'size-1.5 shrink-0 rounded-full bg-destructive') : 'size-1.5 shrink-0 rounded-full bg-muted-foreground/50'} aria-hidden />
                      <p className="truncate text-ui font-medium">{p.label}</p>
                    </div>
                    <p className="truncate font-mono text-micro text-muted-foreground">{p.base_url}</p>
                    {st && (
                      <p className={st.ok ? 'mt-1 flex items-center gap-1 font-mono text-micro text-status-done' : 'mt-1 flex items-center gap-1 font-mono text-micro text-destructive'}>
                        {st.ok ? <CheckCircle2 className="size-3" /> : <XCircle className="size-3" />} {st.ok ? '连接正常' : st.message}
                      </p>
                    )}
                  </div>
                  <Switch checked={p.enabled !== false} onCheckedChange={() => void toggleProvider(p)} aria-label={`启用 ${p.label}`} />
                  <Button variant="ghost" size="xs" disabled={testing === pid} onClick={() => void testProvider(pid)}>
                    {testing === pid ? <Spinner className="size-3" /> : '测试'}
                  </Button>
                  <Button
                    variant="ghost" size="xs"
                    disabled={discovering === pid || p.builtin}
                    title={p.builtin ? '内置免费模型的列表由 Maxma 管理，写回会被后端拒绝' : '从该渠道拉取可用模型并写回'}
                    onClick={() => void discoverForExisting(p)}
                  >
                    {discovering === pid ? <Spinner className="size-3" /> : '拉取模型'}
                  </Button>
                  <Button variant="ghost" size="xs" disabled={rechecking === pid} onClick={() => void recheckHealth(p)}>
                    {rechecking === pid ? <Spinner className="size-3" /> : '检测'}
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label="删除渠道" onClick={() => void removeProvider(pid)}><Trash2 /></Button>
                </div>
              )
            })}
            {providers.length === 0 && (
              <div className="border-b border-[var(--nd-rule)] py-8">
                <span className="nd-eyebrow flex items-center gap-1.5">
                  <span className="size-1.5 rounded-full bg-muted-foreground/50" aria-hidden />
                  providers / 00
                </span>
                <p className="nd-title-sm mt-1">尚未配置任何渠道。</p>
                <p className="mt-1.5 text-meta text-muted-foreground">内置免费通道无需配置即可使用。</p>
              </div>
            )}
          </section>

          {pluginModels.length > 0 && (
            <section className="mt-5 border-b border-[var(--nd-rule)] pb-3">
              <h3 className="nd-section-title">插件提供的模型</h3>
              <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-micro text-muted-foreground">
                {pluginModels.map((m, i) => <span key={i}>{m.displayName || m.name}</span>)}
              </div>
            </section>
          )}

          <section className="mt-7">
            <h3 className="nd-section-title">添加渠道</h3>
            <div className="border-y border-[var(--nd-rule)] py-3">
              <div className="mb-3 flex flex-wrap border-b border-[var(--nd-rule)]">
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
                {/* THINK-CAP-002：不开这个开关，该渠道的模型在输入框底部只会显示
                    「关闭」一档——pi 按模型的 reasoning 能力裁剪档位。 */}
                <label className="flex items-center justify-between gap-2 text-meta text-muted-foreground sm:col-span-2">
                  <span>该渠道的模型支持思考档位<span className="ml-1 opacity-70">（开启后可在输入框底部切换思考强度）</span></span>
                  <Switch checked={form.reasoning} onCheckedChange={(v) => setForm({ ...form, reasoning: v })} aria-label="支持思考档位" />
                </label>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--nd-rule)] pt-3">
                <p className="font-mono text-micro text-muted-foreground">Key 经信封加密存储，界面只显示脱敏值。</p>
                <div className="flex items-center gap-2">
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
            </div>
          </section>

          <p className="mt-6 font-mono text-micro text-muted-foreground">
            模型不可用？<Link to="/help" className="text-foreground underline underline-offset-4">查看帮助</Link>
          </p>
        </>
      )}
    </div>
  )
}
