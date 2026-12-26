import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/api'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { showToast } from '@/lib/toast'
import type { ProviderConfig } from '@/types'
import type { ModelAuthProvider } from '@/api/modelAuth'
import { useSessionStore } from '@/stores/session'
import { useSetting } from '@/hooks/useSetting'
import { moveProviderId, orderProviderRunway } from '@/lib/providerRunway'
import {
  buildModelScopeRows,
  filterModelScopeGroups,
  groupModelScopeRows,
  type PluginModelRef,
} from '@/lib/providerScope'
import { createEmptyProviderForm, type ProviderFormState } from '@/lib/providerPresets'

export type ProviderHealthMap = Record<string, { ok: boolean; message?: string; latencyMs?: number }>
export type SystemHardware = Awaited<ReturnType<typeof api.systemHardware>>
export type ModelRouting = Awaited<ReturnType<typeof api.modelRouting>>

/** 模型页的数据与动作；ProvidersView 只负责拼装展示组件。 */
export function useProvidersPage() {
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const [pluginModels, setPluginModels] = useState<PluginModelRef[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [creating, setCreating] = useState(false)
  const [editingProvider, setEditingProvider] = useState<ProviderConfig | null>(null)
  const [form, setForm] = useState<ProviderFormState>(() => createEmptyProviderForm())
  const [testing, setTesting] = useState<string | null>(null)
  // 健康状态以后端落库值为准（listProviders 带回），不再用本地临时结果覆盖。
  const [health] = useState<ProviderHealthMap>({})
  const [discovering, setDiscovering] = useState<string | null>(null)
  const [rechecking, setRechecking] = useState<string | null>(null)
  const [modelAuthProviders, setModelAuthProviders] = useState<ModelAuthProvider[]>([])
  const [modelAuthBusy, setModelAuthBusy] = useState<string | null>(null)
  const sessionId = useSessionStore((s) => s.sessionId)
  const [formBusy, setFormBusy] = useState<'test' | 'discover' | null>(null)
  const [formModels, setFormModels] = useState<string[]>([])
  const [pickedModels, setPickedModels] = useState<string[]>([])
  const [hardware, setHardware] = useState<SystemHardware | null>(null)
  const [routing, setRouting] = useState<ModelRouting | null>(null)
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
  const enabledModelsDraftRef = useRef<string[]>([])
  const scopeSaveSeqRef = useRef(0)
  const [scopeSaving, setScopeSaving] = useState(false)
  const [reordering, setReordering] = useState<string | null>(null)
  const [modelScopeQuery, setModelScopeQuery] = useState('')
  const [expandedModelProviders, setExpandedModelProviders] = useState<Set<string>>(new Set())

  useEffect(() => {
    const next = Array.isArray(enabledModelsSetting) ? enabledModelsSetting : []
    enabledModelsDraftRef.current = next
    setEnabledModelsDraft(next)
  }, [enabledModelsSetting])

  const modelScopeRows = useMemo(
    () => buildModelScopeRows(providers, pluginModels),
    [pluginModels, providers],
  )

  // R5：模型范围可能有数百个条目。按渠道分组并提供搜索，默认折叠；搜索时
  // 自动展开命中的渠道，避免用户为了找一个模型滚 200 多行。
  const modelScopeGroups = useMemo(() => groupModelScopeRows(modelScopeRows), [modelScopeRows])

  const filteredModelScopeGroups = useMemo(
    () => filterModelScopeGroups(modelScopeGroups, modelScopeQuery),
    [modelScopeGroups, modelScopeQuery],
  )

  const toggleModelProvider = (provider: string) => {
    setExpandedModelProviders((current) => {
      const next = new Set(current)
      if (next.has(provider)) next.delete(provider)
      else next.add(provider)
      return next
    })
  }

  const toggleAllModelProviders = () => {
    const allExpanded = modelScopeGroups.every((group) => expandedModelProviders.has(group.provider))
    setExpandedModelProviders(allExpanded
      ? new Set()
      : new Set(modelScopeGroups.map((group) => group.provider)))
  }

  const toggleModelScope = (key: string) => {
    const previous = enabledModelsDraftRef.current
    const next = previous.includes(key)
      ? previous.filter((item) => item !== key)
      : [...previous, key]
    const seq = ++scopeSaveSeqRef.current
    enabledModelsDraftRef.current = next
    setEnabledModelsDraft(next)
    setScopeSaving(true)
    void api.setSetting('enabledModels', next)
      .then(() => {
        window.dispatchEvent(new CustomEvent('maxma:setting-changed', {
          detail: { key: 'enabledModels', value: next },
        }))
      })
      .catch((error) => {
        if (seq === scopeSaveSeqRef.current) {
          enabledModelsDraftRef.current = previous
          setEnabledModelsDraft(previous)
        }
        showToast('保存模型范围失败：' + (error instanceof Error ? error.message : String(error)), 'error')
      })
      .finally(() => { if (seq === scopeSaveSeqRef.current) setScopeSaving(false) })
  }

  const clearModelScope = () => {
    const previous = enabledModelsDraftRef.current
    const seq = ++scopeSaveSeqRef.current
    enabledModelsDraftRef.current = []
    setEnabledModelsDraft([])
    setScopeSaving(true)
    void api.setSetting('enabledModels', [])
      .then(() => window.dispatchEvent(new CustomEvent('maxma:setting-changed', { detail: { key: 'enabledModels', value: [] } })))
      .catch((error) => {
        if (seq === scopeSaveSeqRef.current) {
          enabledModelsDraftRef.current = previous
          setEnabledModelsDraft(previous)
        }
        showToast('清空模型范围失败：' + (error instanceof Error ? error.message : String(error)), 'error')
      })
      .finally(() => { if (seq === scopeSaveSeqRef.current) setScopeSaving(false) })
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
    // 辅助请求与 listProviders 同拍并行发起（原先等 listProviders 回来才发，制造两波错峰回填提交）；
    // loading 仍在渠道列表就绪时立即解锁，辅助数据在后台陆续到位，不延长首屏等待。
    void api.magpieStatus().then((r) => setMagpieRunning(r.running)).catch(() => setMagpieRunning(false))
    if (withAux) void loadAux()
    try {
      const res = await api.listProviders()
      setProviders(res.providers ?? [])
      setLoadError('')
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
      const providerId = `custom-${globalThis.crypto?.randomUUID?.().replace(/-/g, '').slice(0, 10) ?? Date.now().toString(36)}`
      await api.createProvider({ id: providerId, label: form.label.trim(), provider_type: form.provider_type, base_url: form.base_url, api_key: form.api_key, supports_vision: form.supports_vision, ...(pickedModels.length ? { models: pickedModels } : {}) } as Partial<ProviderConfig>)
      showToast('已添加渠道')
      setForm(createEmptyProviderForm())
      setFormModels([]); setPickedModels([])
      await load()
    } catch (e) {
      showToast('添加失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setCreating(false) }
  }

  const testProvider = async (id: string) => {
    setTesting(id)
    try {
      // 走 /health 而不是 /test：只有它会把结果落库。此前测试结果只存在
      // 本地 state 里并优先于持久化值，刷新后「连续失败/上次成功」永远看不到。
      await api.checkProviderHealth(id)
      await load()
    } catch (e) {
      showToast('测试失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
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
      await api.checkProviderHealth(pid)
      // 结果已落库，重新拉列表即可看到最新失败次数与上次成功时间。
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
    // 与界面判定保持同一口径：缺省 enabled 视为启用，否则 `!undefined` 恒为 true，
    // 点开关写回 true、界面纹丝不动。
    const enabled = p.enabled !== false
    try {
      await api.updateProvider(p.id ?? p.label, { enabled: !enabled })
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

  const togglePickedModel = (model: string) => {
    setPickedModels((prev) => (prev.includes(model) ? prev.filter((x) => x !== model) : [...prev, model]))
  }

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

  return {
    providers,
    pluginModels,
    loading,
    loadError,
    creating,
    editingProvider,
    form,
    testing,
    health,
    discovering,
    rechecking,
    modelAuthProviders,
    modelAuthBusy,
    sessionId,
    formBusy,
    formModels,
    pickedModels,
    hardware,
    routing,
    probing,
    localPreset,
    localSetupBusy,
    magpieRunning,
    magpieBusy,
    openActions,
    enabledModelsDraft,
    scopeSaving,
    reordering,
    modelScopeQuery,
    expandedModelProviders,
    modelScopeRows,
    modelScopeGroups,
    filteredModelScopeGroups,
    runway,
    enabledRunway,
    setForm,
    setEditingProvider,
    setLocalPreset,
    setModelScopeQuery,
    load,
    toggleModelProvider,
    toggleAllModelProviders,
    toggleModelScope,
    clearModelScope,
    togglePickedModel,
    loginModelAuth,
    logoutModelAuth,
    refreshHardware,
    setupLocalModel,
    syncMagpie,
    createProvider,
    testProvider,
    discoverForExisting,
    recheckHealth,
    testFormConnection,
    discoverForForm,
    toggleProvider,
    removeProvider,
    toggleActions,
    moveProvider,
  }
}
