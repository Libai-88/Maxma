/**
 * stores/jetHub/core.ts — 渠道、模型、排序与账号类动作。
 *
 * 从 `stores/jetHub.ts` 拆出（体量棘轮）。**函数体逐字未改**，只是搬家：
 * 工厂顶部把 `ctx` 解构成本名，动作体里 `set` / `get` / `run` / `refresh` /
 * `refreshChatModels` 的写法与拆分前完全一致。
 *
 * 为什么这些在一起：它们是 store 的骨架——渠道清单、模型开关、渠道排序、
 * 账号增删与限流重置。`refresh()`（在 context.ts）重拉的正是这些动作写的状态。
 *
 * 不含登录会话与 badge 轮询（在 session.ts，它们自带闭包可变状态），
 * 也不含 usage / backup / opencode / onboarding（在 data.ts，纯拉取与导出）。
 */

import { callJetHub } from '@/api'
import { toErrorMessage } from '@/utils/error'
import { supportsPermanentLock } from '@/utils/jetHub/credits-capabilities'

import { EMPTY_STATUS } from './types'
import type {
  JetHubAccount,
  JetHubModel,
  JetHubProviderStatus,
} from './types'
import type { JetHubContext } from './context'

export function createCoreActions(ctx: JetHubContext) {
  const { set, get, run, refresh, refreshChatModels } = ctx

  /** 插件未启用/宿主未就绪时的说明（不是错误，界面据此提示「先去启用插件」）。 */
  /** 正在执行的动作标识（按钮据此禁用，避免重复提交）。 */

  function statusOf(provider: string): JetHubProviderStatus {
    return get().statuses[provider] ?? EMPTY_STATUS
  }

  /** 已打开的渠道（rail 上半区），顺序即插件的自动选号优先级。 */
  function openProviders() { return get().routes.filter((route) => !(get().statuses[route.id]?.closed ?? false)) }

  /** 已关闭的渠道（rail 下半区）。 */
  function closedProviders() { return get().routes.filter((route) => get().statuses[route.id]?.closed ?? false) }

  /** 全部账号数（页头概览用）。 */
  function accountTotal() { return get().routes.reduce((sum, route) => sum + (get().statuses[route.id]?.accounts.total ?? 0), 0) }

  /** 已启用账号数。 */
  function accountEnabled() { return get().routes.reduce((sum, route) => sum + (get().statuses[route.id]?.accounts.enabled ?? 0), 0) }

  function accountsOf(provider: string): JetHubAccount[] {
    return get().accounts.filter((account) => account.provider === provider)
  }

  function setPluginName(name: string) {
    set({ pluginName: name })
  }

  async function loadModels(provider: string) {
    set({ modelsLoading: true })
    set({ error: '' })
    try {
      const res = await callJetHub<{ models: JetHubModel[] }>('model.list', { provider })
      set({ models: Array.isArray(res?.models) ? res.models : [] })
    } catch (e) {
      set({ error: toErrorMessage(e) })
      set({ models: [] })
    } finally {
      set({ modelsLoading: false })
    }
  }

  function clearModels() {
    set({ models: [] })
  }

  // ── 写操作 ──
  //
  // 入参形状全部来自插件自身的校验文案（真机探测：把 {} 喂进去读它的 bad-request），
  // 不是猜的：
  //   provider.setEnabled  → { provider, enabled }        「provider 与非空布尔 enabled 必填」
  //   model.setDisabled    → { provider, modelId, disabled } 「provider 与 modelId 必填」
  //   account.test/refresh → { accountId }                  「缺少 accountId」
  //   account.delete       → { accountId }
  //   account.reset        → {}                             （清限流冷却，全局）
  //
  // ⚠️ 写完全走整轮 `refresh()` / `loadModels()` 重新读，不做本地乐观更新 ——
  // 插件侧会被后台任务改（续期调度、目录预热、自动签到），乐观状态必然与它分叉。

  /** 打开/关闭一个渠道（对应插件 rail 的「已打开/已关闭」分组）。 */
  async function setProviderEnabled(provider: string, enabled: boolean) {
    await run(`provider:${provider}`, async () => {
      await callJetHub('provider.setEnabled', { provider, enabled })
      await refresh()
    })
  }

  /** 停用/启用单个模型。 */
  async function setModelDisabled(provider: string, modelId: string, disabled: boolean) {
    await run(`model:${modelId}`, async () => {
      await callJetHub('model.setDisabled', { provider, modelId, disabled })
      await loadModels(provider)
      await refresh()
    })
  }

  /** 测试单个账号（连通性 + 凭据有效性）。 */
  async function testAccount(accountId: string) {
    return await run(`test:${accountId}`, () => callJetHub('account.test', { accountId }))
  }

  /** 续期单个账号的凭据。 */
  async function refreshAccount(accountId: string) {
    return await run(`refresh:${accountId}`, async () => {
      const result = await callJetHub('account.refresh', { accountId })
      await refresh()
      return result
    })
  }

  /** 删除账号（不可逆）。 */
  async function deleteAccount(accountId: string) {
    await run(`delete:${accountId}`, async () => {
      await callJetHub('account.delete', { accountId })
      await refresh()
      // 删账号后插件可能不再提供该渠道模型 → 聊天页清单同步收缩
      void refreshChatModels()
    })
  }

  /** 清空全部限流冷却（插件侧 account.reset）。 */
  async function resetRateLimits() {
    return await run('reset-all', async () => {
      const result = await callJetHub<{ clearedCount: number; accountCount: number }>('account.reset', {})
      await refresh()
      return result
    })
  }

  // ── 批量 / 排序 / 账号更新 ──
  //
  // 入参照插件的校验文案逐字对齐（真机探测）：
  //   account.retest {accountId?}          account.retestAll {}        account.resetAll {}
  //   account.update {accountId, patch}    account.reorder {provider, orderedIds} ← 注意不是 order
  //   model.setAllDisabled {provider, disabled}                        model.clearDead {provider}
  //   model.setDisabledMany {provider, modelIds, disabled}
  //   provider.getOrder {}                 provider.setOrder {order: string[]}
  //   usage.autoCheckin {}                 usage.autoCheckin {enabled: boolean}

  /** 重测单个账号的连通性并清掉已恢复的限流标记。 */
  async function retestAccount(accountId: string) {
    return await run(`retest:${accountId}`, async () => {
      const result = await callJetHub('account.retest', { accountId })
      await refresh()
      return result
    })
  }

  /** 重测该渠道全部账号。 */
  async function retestAllAccounts() {
    return await run('retest-all', async () => {
      const result = await callJetHub<{ accounts?: unknown[]; clearedCount?: number }>('account.retestAll', {})
      await refresh()
      return result
    })
  }

  /** 清空全部账号的限流冷却（比单账号 account.reset 范围更广）。 */
  async function resetAllRateLimits() {
    return await run('reset-all-accounts', async () => {
      const result = await callJetHub<{ clearedCount?: number; accountCount?: number }>('account.resetAll', {})
      await refresh()
      return result
    })
  }

  /** 更新账号（改名 / 启停等；`patch` 直接交给插件的 pool.updateAccount）。 */
  async function updateAccount(accountId: string, patch: Record<string, unknown>) {
    return await run(`update:${accountId}`, async () => {
      const result = await callJetHub('account.update', { accountId, patch })
      await refresh()
      return result
    })
  }

  /**
   * 保存账号顺序（顺序即插件自动选号的优先级）。
   *
   * ⚠️ 参数名是 **`orderedIds`**，不是 `order` —— 插件校验的是
   * `Array.isArray(req.orderedIds)`，传错键名只回一句「orderedIds 必须是字符串数组」，
   * 不报错、不崩，界面上表现为「拖了没反应」。
   * （`provider.setOrder` 用的才是 `order`，两者不同名，别互抄。）
   */
  async function reorderAccounts(provider: string, orderedIds: string[]) {
    return await run(`reorder:${provider}`, async () => {
      const result = await callJetHub('account.reorder', { provider, orderedIds })
      await refresh()
      return result
    })
  }

  /** 一键停用/启用该渠道全部模型。 */
  async function setAllModelsDisabled(provider: string, disabled: boolean) {
    return await run(`models-all:${provider}`, async () => {
      const result = await callJetHub('model.setAllDisabled', { provider, disabled })
      await loadModels(provider)
      await refresh()
      return result
    })
  }

  /** 清理「上游失效」标记（让被误判的模型重新可用）。 */
  async function clearDeadModels(provider: string) {
    return await run(`models-clear:${provider}`, async () => {
      const result = await callJetHub('model.clearDead', { provider })
      await loadModels(provider)
      await refresh()
      return result
    })
  }

  /** 批量停用/启用指定模型。 */
  async function setModelsDisabled(provider: string, modelIds: string[], disabled: boolean) {
    return await run(`models-many:${provider}`, async () => {
      const result = await callJetHub('model.setDisabledMany', { provider, modelIds, disabled })
      await loadModels(provider)
      await refresh()
      return result
    })
  }

  async function loadProviderOrder() {
    try {
      const res = await callJetHub<{ order?: string[] }>('provider.getOrder', {})
      set({ providerOrder: Array.isArray(res?.order) ? res.order : [] })
    } catch {
      set({ providerOrder: [] })
    }
  }

  async function saveProviderOrder(order: string[]) {
    return await run('provider-order', async () => {
      await callJetHub('provider.setOrder', { order })
      await loadProviderOrder()
      await refresh()
    })
  }

  /** 把某渠道上移/下移一位（顺序即自动选号优先级）。 */
  async function moveProvider(provider: string, delta: number) {
    const ids = get().routes.map((item) => item.id)
    const from = ids.indexOf(provider)
    if (from < 0) return
    const to = from + delta
    if (to < 0 || to >= ids.length) return
    const next = [...ids]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved!)
    await saveProviderOrder(next)
  }

  function clearAccountDetail() {
    set({ clineRequestLog: [] })
    set({ clineRequestLogAccount: '' })
    set({ onboarding: null })
  }

  // ── 锁定永久积分（credits.permanentLock）──
  //
  // 语义（README + 插件文案）：锁上以后**只消耗**「N 天内到期」的积分包
  //（那部分再不用就作废），这类积分用尽后**没有可用账号** —— 而不是偷偷烧掉永久积分。
  //
  // ⚠️ 三条来自插件的事故记录：
  //   1. **N 必须用插件回的 `windowDays`**，不能写死 15：它可被
  //      `DSH_BUDDY_EXPIRING_WINDOW_DAYS` 覆盖，写死会让文案与实际选号判据分叉；
  //   2. **判据是「是否按到期时间分桶」不是「是不是 buddy」**：trae / lobsterai 与
  //      buddy 系走同一套分桶，若落到 Loomy 那套「每日赠送额度」文案就是错的
  //      （它们根本没有「每日额度」概念）—— 这层判断整个交给搬运过来的
  //      `permanentLockCopy()`；
  //   3. Loomy 没有窗口概念（服务端直接给两个命名池），插件对它**不回** windowDays。

  async function loadPermanentLock(provider: string) {
    if (!supportsPermanentLock(provider)) return
    try {
      const res = await callJetHub<{ provider: string; locked: boolean; windowDays?: number }>('credits.permanentLock', { provider })
      set({ permanentLocks: {
        ...get().permanentLocks,
        [provider]: { locked: res?.locked === true, ...(typeof res?.windowDays === 'number' ? { windowDays: res.windowDays } : {}) },
      } })
    } catch (e) {
      set({ error: toErrorMessage(e) })
    }
  }

  async function setPermanentLock(provider: string, locked: boolean) {
    return await run(`permanent-lock:${provider}`, async () => {
      const res = await callJetHub<{ locked: boolean; windowDays?: number }>('credits.permanentLock', { provider, locked })
      set({ permanentLocks: {
        ...get().permanentLocks,
        [provider]: { locked: res?.locked === true, ...(typeof res?.windowDays === 'number' ? { windowDays: res.windowDays } : {}) },
      } })
      return get().permanentLocks[provider]
    })
  }
  return {
    statusOf,
    openProviders,
    closedProviders,
    accountTotal,
    accountEnabled,
    accountsOf,
    setPluginName,
    loadModels,
    clearModels,
    setProviderEnabled,
    setModelDisabled,
    testAccount,
    refreshAccount,
    deleteAccount,
    resetRateLimits,
    retestAccount,
    retestAllAccounts,
    resetAllRateLimits,
    updateAccount,
    reorderAccounts,
    setAllModelsDisabled,
    clearDeadModels,
    setModelsDisabled,
    loadProviderOrder,
    saveProviderOrder,
    moveProvider,
    clearAccountDetail,
    loadPermanentLock,
    setPermanentLock,
  }
}
