/**
 * stores/jetHub/data.ts — 用量、网关、积分、备份、opencode、签到、Cline、新人任务。
 *
 * 从 `stores/jetHub.ts` 拆出（体量棘轮）。**函数体逐字未改**，只是搬家。
 *
 * 为什么这些在一起：它们是**纯拉取/导出**类动作，不持有任何长生命周期状态
 * （定时器、世代号都在 session.ts，缓存与存储函数在 context/core）。
 * 每一组都是「调一个插件 RPC → set 回状态」，失败走 `run` 的统一 error 出口。
 */

import { callJetHub, request } from '@/api'
import { toErrorMessage } from '@/utils/error'

import type {
  JetHubClaimSummary,
  JetHubCreditsAccount,
  JetHubGatewayStatus,
  JetHubImportResult,
  JetHubOnboardingTask,
  JetHubUsageChannel,
  JetHubUsageTotals,
} from './types'
import type { JetHubContext } from './context'

export function createDataActions(ctx: JetHubContext) {
  const { set, get, run, refresh, refreshChatModels } = ctx

  async function loadUsage() {
    set({ usageLoading: true })
    set({ error: '' })
    try {
      const [ledger, history] = await Promise.all([
        callJetHub<{ snapshot?: { channels?: JetHubUsageChannel[]; totals?: JetHubUsageTotals } }>('usage.tokenLedger', {}),
        callJetHub<{ history?: Array<Record<string, unknown>>; totals?: JetHubUsageTotals }>('usage.tokenLedgerHistory', {}),
      ])
      set({ usageChannels: ledger?.snapshot?.channels ?? [] })
      set({ usage: ledger?.snapshot?.totals ?? history?.totals ?? null })
      set({ usageHistory: Array.isArray(history?.history) ? history.history : [] })
    } catch (e) {
      set({ error: toErrorMessage(e) })
      set({ usage: null })
      set({ usageChannels: [] })
      set({ usageHistory: [] })
    } finally {
      set({ usageLoading: false })
    }
  }

  // ── 本机 OpenAI 网关（gateway.*）──
  //
  // ⚠️ 开关**不是**直接调 `gateway.setEnabled`：Maxma 的宿主在装配时按插件配置
  // 设置 `DSH_OPENAI_GATEWAY_ENABLED`，插件一旦看到该 env 为停用，`setEnabled`
  // 也不会让它监听端口（它自己会在状态里回 `blockedByEnv: true`）。
  // 所以这里把开关写进**插件配置**，并如实告知需要重启后端。

  /**
   * Maxma 侧设置里的网关开关（真正被这个界面写、并在装配时注入 env 的那个值）。
   *
   * ⚠️ 必须与插件自己的偏好分开：插件 `state.json` 里的 gatewayEnabled 默认是 true，
   * 而 Maxma 默认是 false —— 只看插件那份会让按钮显示成「停用网关」，
   * 用户点下去写的却已经是 false，完全对不上。
   */

  async function loadGateway() {
    set({ gatewayLoading: true })
    set({ error: '' })
    try {
      const [status, config] = await Promise.all([
        callJetHub<JetHubGatewayStatus>('gateway.getEnabled', {}),
        request<{ config: Record<string, unknown> }>(`/plugins/${encodeURIComponent(get().pluginName)}/config`),
      ])
      set({ gateway: status })
      set({ gatewayConfigEnabled: config?.config?.gatewayEnabled === true })
    } catch (e) {
      set({ error: toErrorMessage(e) })
      set({ gateway: null })
    } finally {
      set({ gatewayLoading: false })
    }
  }

  /** 写插件配置里的 gatewayEnabled（需重启后端生效）。 */
  async function setGatewayEnabled(enabled: boolean) {
    await run('gateway', async () => {
      const current = await request<{ config: Record<string, unknown> }>(
        `/plugins/${encodeURIComponent(get().pluginName)}/config`,
      )
      await request(`/plugins/${encodeURIComponent(get().pluginName)}/config`, {
        method: 'PUT',
        body: JSON.stringify({ config: { ...(current?.config ?? {}), gatewayEnabled: enabled } }),
      })
      await loadGateway()
    })
  }

  async function loadCredits(provider: string) {
    set({ creditsLoading: true })
    set({ error: '' })
    try {
      const res = await callJetHub<{ accounts?: JetHubCreditsAccount[]; windowDays?: number }>('credits.balances', { provider })
      set({ credits: {
        ...get().credits,
        [provider]: { accounts: res?.accounts ?? [], windowDays: res?.windowDays },
      } })
    } catch (e) {
      set({ error: toErrorMessage(e) })
      set({ credits: { ...get().credits, [provider]: { accounts: [] } } })
    } finally {
      set({ creditsLoading: false })
    }
  }

  /** 一键领取该渠道当天的积分。 */
  async function claimCredits(provider: string) {
    const result = await run(`claim:${provider}`, () =>
      callJetHub<{ summary?: JetHubClaimSummary }>('credits.claimAll', { provider }),
    )
    await loadCredits(provider)
    await refresh()
    return result
  }

  async function loadBackupStatus() {
    set({ error: '' })
    try {
      set({ backupStatus: await callJetHub<{ accounts: number; withoutExpiry: number }>('backup.status', {}) })
    } catch (e) {
      set({ error: toErrorMessage(e) })
      set({ backupStatus: null })
    }
  }

  /** 导出快照（**含明文凭据**，调用方必须先让用户确认）。 */
  async function exportBackup() {
    set({ backupBusy: true })
    set({ error: '' })
    try {
      const res = await callJetHub<{ payload: unknown; warnings?: string[] }>('backup.export', {})
      set({ backupWarnings: Array.isArray(res?.warnings) ? res.warnings : [] })
      return res?.payload
    } catch (e) {
      set({ error: toErrorMessage(e) })
      throw e
    } finally {
      set({ backupBusy: false })
    }
  }

  /** 导入快照（**整体替换**当前账号池与凭据）。 */
  async function importBackup(payload: unknown) {
    set({ backupBusy: true })
    set({ error: '' })
    set({ backupResult: null })
    try {
      const res = await callJetHub<JetHubImportResult>('backup.import', { payload })
      set({ backupResult: res ?? null })
      await loadBackupStatus()
      await refresh()
      return res
    } catch (e) {
      set({ error: toErrorMessage(e) })
      throw e
    } finally {
      set({ backupBusy: false })
    }
  }

  /** 轻量校验：只认插件自己的备份格式，避免把任意 JSON 喂进「整体替换」。 */
  function looksLikeBackup(value: unknown): boolean {
    if (!value || typeof value !== 'object') return false
    const record = value as Record<string, unknown>
    const format = typeof record.format === 'string' ? record.format : ''
    return format.startsWith('dsh-codearts-auth/backup') || (record.accounts !== undefined && record.credentials !== undefined)
  }

  // ── OpenCode 专属动作（opencode.*）──
  //
  // 五个方法都是 OpenCode 独有（真机确认的入参 / 回执）：
  //   addAccount {apiKey, nickname?}  → {accountId, existed}   ← **唯一不跳浏览器**的登录：手动粘贴 key
  //   addAnonymous {nickname?}        → {accountId, existed}   ← 匿名通道 = 池里一条 api_key='public' 的普通条目
  //   setProxy {accountId, proxy}     → {proxy, label}         ← 空串 = 清除（回到共享本机出口）
  //   testProxy {proxy}               → {exitIp, country, latencyMs}
  //   rotateFingerprint {accountId}   → {generation, projectId}
  //
  // ⚠️ 两条必须如实告诉用户的领域事实（插件自己写在注释里，并要求面板文案按此口径）：
  //   1. **匿名通道按出口 IP 限额，换 key / 换指纹都不增加配额** ——
  //      指纹分离的价值是「防关联」，不是「多拿额度」。要多份额度只能给不同匿名通道配不同代理。
  //   2. 手动粘贴的 key 没有 refresh_token（Zen key 不过期），插件如实标 `refreshable:false`，
  //      界面不要承诺「可自动续期」。

  /** 添加 OpenCode 账号（手动粘贴 API key，不跳浏览器）。 */
  async function addOpencodeAccount(apiKey: string, nickname?: string) {
    return await run('opencode:add', async () => {
      const result = await callJetHub<{ accountId: string; existed: boolean }>('opencode.addAccount', {
        apiKey: apiKey.trim(),
        ...(nickname?.trim() ? { nickname: nickname.trim() } : {}),
      })
      await refresh()
      void refreshChatModels()
      return result
    })
  }

  /** 添加一条匿名通道（各走各的出口）。 */
  async function addOpencodeAnonymous(nickname?: string) {
    return await run('opencode:anon', async () => {
      const result = await callJetHub<{ accountId: string; existed: boolean }>('opencode.addAnonymous', {
        ...(nickname?.trim() ? { nickname: nickname.trim() } : {}),
      })
      await refresh()
      void refreshChatModels()
      return result
    })
  }

  /** 设置/清除某账号的出口代理（空串 = 直连）。 */
  async function setOpencodeProxy(accountId: string, proxy: string) {
    return await run(`opencode:proxy:${accountId}`, async () => {
      const result = await callJetHub<{ proxy: string; label: string }>('opencode.setProxy', { accountId, proxy })
      await refresh()
      return result
    })
  }

  /** 测试一个代理串能否出网（成功回出口 IP 与延迟）。 */
  async function testOpencodeProxy(proxy: string) {
    return await run(`opencode:test:${proxy}`, () =>
      callJetHub<{ exitIp: string; country: string; latencyMs: number }>('opencode.testProxy', { proxy }),
    )
  }

  /** 轮换账号指纹（防关联；不影响配额）。 */
  async function rotateOpencodeFingerprint(accountId: string) {
    return await run(`opencode:fp:${accountId}`, async () => {
      const result = await callJetHub<{ generation: number; projectId: string }>('opencode.rotateFingerprint', { accountId })
      await refresh()
      return result
    })
  }

  async function loadAutoCheckin() {
    try {
      const res = await callJetHub<{ autoCheckin?: { enabled: boolean; lastDate?: string; ranToday?: boolean; running?: boolean; lastResult?: string } }>('usage.autoCheckin', {})
      set({ autoCheckin: res?.autoCheckin ?? null })
    } catch {
      set({ autoCheckin: null })
    }
  }

  async function setAutoCheckin(enabled: boolean) {
    return await run('auto-checkin', async () => {
      const res = await callJetHub<{ autoCheckin?: { enabled: boolean; lastDate?: string; ranToday?: boolean; running?: boolean; lastResult?: string } }>('usage.autoCheckin', { enabled })
      set({ autoCheckin: res?.autoCheckin ?? null })
      return get().autoCheckin
    })
  }

  async function loadClineQuota() {
    set({ clineQuotaLoading: true })
    set({ error: '' })
    try {
      const res = await callJetHub<{ accounts?: Array<Record<string, unknown>> }>('cline.quota', { provider: 'cline' })
      set({ clineQuota: { accounts: Array.isArray(res?.accounts) ? res.accounts : [] } })
    } catch (e) {
      set({ error: toErrorMessage(e) })
      set({ clineQuota: null })
    } finally {
      set({ clineQuotaLoading: false })
    }
  }

  async function loadClineRequestLog(accountId: string, limit?: number) {
    set({ clineRequestLogLoading: true })
    set({ clineRequestLogAccount: accountId })
    set({ error: '' })
    try {
      const res = await callJetHub<{ rows?: Array<Record<string, unknown>> }>('cline.requestLog', {
        provider: 'cline',
        accountId,
        ...(limit ? { limit } : {}),
      })
      set({ clineRequestLog: Array.isArray(res?.rows) ? res.rows : [] })
    } catch (e) {
      set({ error: toErrorMessage(e) })
      set({ clineRequestLog: [] })
    } finally {
      set({ clineRequestLogLoading: false })
    }
  }

  /** 把插件的三个平行 Record 合成界面好用的任务行。 */
  function toOnboardingTasks(res: Record<string, unknown>): JetHubOnboardingTask[] {
    const titles = (res?.titles ?? {}) as Record<string, unknown>
    const done = (res?.tasks ?? {}) as Record<string, unknown>
    const points = (res?.points ?? {}) as Record<string, unknown>
    return Object.keys(titles).map((key) => ({
      key,
      title: String(titles[key] ?? key),
      claimed: done[key] === true,
      points: typeof points[key] === 'number' ? (points[key] as number) : undefined,
    }))
  }

  async function loadOnboarding(provider: string, accountId: string) {
    set({ onboardingLoading: true })
    set({ error: '' })
    try {
      const res = await callJetHub<Record<string, unknown>>('onboarding.status', { provider, accountId })
      set({ onboarding: {
        provider,
        accountId,
        tasks: toOnboardingTasks(res),
        earned: typeof res?.earned === 'number' ? res.earned : undefined,
        total: typeof res?.total === 'number' ? res.total : undefined,
      } })
    } catch (e) {
      set({ error: toErrorMessage(e) })
      set({ onboarding: null })
    } finally {
      set({ onboardingLoading: false })
    }
  }

  async function claimOnboarding(provider: string, accountId: string) {
    return await run(`onboarding:${accountId}`, async () => {
      const res = await callJetHub<Record<string, unknown>>('onboarding.claim', { provider, accountId })
      await loadOnboarding(provider, accountId)
      await refresh()
      return res
    })
  }
  return {
    loadUsage,
    loadGateway,
    setGatewayEnabled,
    loadCredits,
    claimCredits,
    loadBackupStatus,
    exportBackup,
    importBackup,
    looksLikeBackup,
    addOpencodeAccount,
    addOpencodeAnonymous,
    setOpencodeProxy,
    testOpencodeProxy,
    rotateOpencodeFingerprint,
    loadAutoCheckin,
    setAutoCheckin,
    loadClineQuota,
    loadClineRequestLog,
    toOnboardingTasks,
    loadOnboarding,
    claimOnboarding,
  }
}
