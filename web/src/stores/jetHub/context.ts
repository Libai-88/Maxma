/**
 * stores/jetHub/context.ts — store 的跨组共用动作与上下文类型。
 *
 * 从 `stores/jetHub.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 为什么这三样单独成文件：它们被 70 个动作里的绝大多数调用。
 *
 * - `run(key, task)`：统一的 pending / error 包裹（60+ 个动作用它）
 * - `refresh()`：全量重拉（读操作一律走它，不做增量 patch）
 * - `refreshChatModels()`：账号变化后刷新聊天页模型清单
 *
 * 放进任何一组（core / session / data）都会让另两组反向依赖那一组的内部实现。
 * 单列后依赖方向是单向的：types ← context ← {core, session, data} ← jetHub.ts。
 *
 * ## 工厂解构
 *
 * `createContextActions(set, get)` 返回的动作体与拆分前**逐字相同**：`set` / `get`
 * 是工厂参数，闭包照旧。其余三组用 `JetHubContext` 的字段解构，同样不改函数体。
 */

import { callJetHub, request } from '@/api'
import { toErrorMessage } from '@/utils/error'

import type {
  AccountListResponse,
  JetHubAccount,
  JetHubBadgePreference,
  JetHubBadgeReading,
  JetHubCredits,
  JetHubData,
  JetHubGatewayStatus,
  JetHubGet,
  JetHubImportResult,
  JetHubLoginSession,
  JetHubModel,
  JetHubOnboarding,
  JetHubProviderRoute,
  JetHubProviderStatus,
  JetHubSet,
  JetHubUsageChannel,
  JetHubUsageTotals,
  ProviderStatusResponse,
} from './types'

/** store 的初始数据（40 个字段）。`refresh()` 写的就是这些字段。 */
export const JET_HUB_INITIAL_DATA = {
  pluginName: 'codearts-auth',
  routes: [] as JetHubProviderRoute[],
  statuses: {} as Record<string, JetHubProviderStatus>,
  accounts: [] as JetHubAccount[],
  loading: false,
  error: '',
  notReady: '',
  pending: '',
  models: [] as JetHubModel[],
  modelsLoading: false,
  login: null as JetHubLoginSession | null,
  usage: null as JetHubUsageTotals | null,
  usageChannels: [] as JetHubUsageChannel[],
  usageHistory: [] as Array<Record<string, unknown>>,
  usageLoading: false,
  gateway: null as JetHubGatewayStatus | null,
  gatewayLoading: false,
  gatewayConfigEnabled: false,
  credits: {} as Record<string, JetHubCredits> | null,
  creditsLoading: false,
  backupStatus: null as { accounts: number; withoutExpiry: number } | null,
  backupBusy: false,
  backupWarnings: [] as string[],
  backupResult: null as JetHubImportResult | null,
  badge: null as JetHubBadgeReading | null,
  badgeLoading: false,
  badgeFailed: false,
  badgeError: '',
  badgeProvider: '',
  badgePreference: 'auto' as JetHubBadgePreference,
  autoCheckin: null as { enabled: boolean; lastDate?: string; ranToday?: boolean; running?: boolean; lastResult?: string } | null,
  permanentLocks: {} as Record<string, { locked: boolean; windowDays?: number }>,
  clineQuota: null as { accounts: Array<Record<string, unknown>> } | null,
  clineQuotaLoading: false,
  clineRequestLog: [] as Array<Record<string, unknown>>,
  clineRequestLogAccount: '',
  clineRequestLogLoading: false,
  onboarding: null as JetHubOnboarding | null,
  onboardingLoading: false,
  providerOrder: [] as string[],
} satisfies JetHubData

// ── 跨组共用动作 ──────────────────────────────────────────

export function createContextActions(set: JetHubSet, get: JetHubGet) {
  async function run<T>(key: string, task: () => Promise<T>): Promise<T> {
    set({ pending: key })
    set({ error: '' })
    try {
      return await task()
    } catch (e) {
      set({ error: toErrorMessage(e) })
      throw e
    } finally {
      set({ pending: '' })
    }
  }

  /** 拉取渠道清单（Maxma 后端转出插件注册的路由）。 */
  async function loadProviders() {
    const res = await request<{ providers: JetHubProviderRoute[]; detail?: string }>(
      `/plugins/${encodeURIComponent(get().pluginName)}/providers`,
    )
    set({ routes: Array.isArray(res?.providers) ? res.providers : [] })
    set({ notReady: get().routes.length === 0 ? (res?.detail || '插件尚未启用或正在启动，请稍后重试。') : '' })
  }

  /**
   * 拉取全部渠道状态 + 账号明细。
   *
   * ⚠️ `account.list` **必须逐渠道调用**：插件的实现是
   * `pool.listAccounts(provider)` → `readAccounts().filter(a => a.provider === provider)`，
   * 严格等值过滤。不传 provider 时 `undefined === 'opencode'` 恒为假 ⇒ **永远返回空数组**。
   *
   * 这里曾经传 `{}` 想「一次拿全部账号」，结果**账号列表永远为空**（即使已登录），
   * 而且不报错、类型也「对」（我把返回类型写成了自己以为的形状）。
   * 插件客户端一直是逐渠道调的（`rpcCall('account.list', { provider })`）。
   */
  async function refresh() {
    set({ loading: true })
    set({ error: '' })
    try {
      await loadProviders()
      if (get().routes.length === 0) {
        set({ statuses: {} })
        set({ accounts: [] })
        return
      }
      const ids = get().routes.map((route) => route.id)
      const [statusRes, ...accountResults] = await Promise.all([
        callJetHub<ProviderStatusResponse>('provider.status', { providers: ids }),
        // 逐渠道并发；单个渠道失败不影响其余（未登录的渠道返回空数组是正常的）
        ...ids.map((id) =>
          callJetHub<AccountListResponse>('account.list', { provider: id }).catch(() => ({ accounts: [] })),
        ),
      ])
      set({ statuses: statusRes?.statuses ?? {} })
      set({ accounts: accountResults.flatMap((res) =>
        Array.isArray(res?.accounts) ? res.accounts : [],
      ) })
    } catch (e) {
      set({ error: toErrorMessage(e) })
      throw e
    } finally {
      set({ loading: false })
    }
  }

  async function refreshChatModels(): Promise<void> {
  try {
    const { useChatStore } = await import('@/stores/chat')
    // 这里不在 React 渲染树里：zustand 的 hook 在组件外调用会抛（v5 走
    // useSyncExternalStore），异常会被下面的 catch 吞掉，模型清单就永远
    // 刷不到。非组件上下文必须走 getState()。
    await useChatStore.getState().fetchAvailableModels({ force: true })
  } catch {
    /* 模型清单刷新失败不影响本页动作（下次进入聊天页挂载时会再拉） */
  }
  }

  return { run, loadProviders, refresh, refreshChatModels }
}

/**
 * 动作工厂的上下文。
 *
 * 每个 `create*Actions(ctx)` 都拿到同一个对象：store 的读写口 + 跨组共用动作。
 * 各工厂顶部 `const { set, get, run, refresh, refreshChatModels } = ctx` 之后，
 * 动作体与拆分前逐字相同。
 */
export interface JetHubContext {
  set: JetHubSet
  get: JetHubGet
  run: <T>(key: string, task: () => Promise<T>) => Promise<T>
  loadProviders: () => Promise<void>
  refresh: () => Promise<void>
  refreshChatModels: () => Promise<void>
}
