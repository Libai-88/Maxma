/**
 * stores/jetHub/types.ts — Jet Hub store 的全部类型与常量。
 *
 * 从 `stores/jetHub.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 纯类型 + 两个运行时常量（`LOGIN_CAPABLE_PROVIDERS` / `EMPTY_STATUS`）。
 * 外部消费者只有 `JetHubAccount`（JetHubView 的账号行）与 `useJetHubStore`，
 * 后者由门面 `stores/jetHub.ts` 导出。
 */

export interface JetHubProviderRoute {
  id: string
  name: string
}

export interface JetHubProviderStatus {
  models: { total: number; disabled: number }
  accounts: { total: number; enabled: number }
  closed: boolean
}

export interface JetHubAccount {
  id: string
  provider: string
  nickname?: string
  enabled?: boolean
  expiresAt?: number | null
  refreshable?: boolean
  [key: string]: unknown
}

export interface ProviderStatusResponse {
  statuses: Record<string, JetHubProviderStatus>
}

export interface AccountListResponse {
  accounts: JetHubAccount[]
}

export interface JetHubModel {
  id: string
  name: string
  disabled: boolean
  dead: boolean
}

/**
 * 支持「浏览器授权登录」（`account.create`）的渠道。
 *
 * 真机探测的边界：`opencode` 与 `jet-hub-auto` 回 `bad-request: unknown provider`
 * —— 前者有自己的 `opencode.addAccount` 入口，后者是聚合伪路由、没有实体账号。
 * 其余 13 个渠道统一走「拿 loginUrl → 用户在浏览器授权 → 轮询 login.poll」。
 */
export const LOGIN_CAPABLE_PROVIDERS: ReadonlySet<string> = new Set([
  'codearts',
  'buddy',
  'workbuddy',
  'lobsterai',
  'qoder',
  'qodercn',
  'trae',
  'cline',
  'loomy',
  'raccoon',
  'minimax',
  'zcode',
  'gemini',
])

export type JetHubLoginStatus = 'waiting' | 'done' | 'timeout' | 'cancelled' | 'error'

/** Token 用量合计（插件 `usage.tokenLedger` 的 totals 形状）。 */
export interface JetHubUsageTotals {
  requests: number
  reportedRequests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  errors: number
}

export interface JetHubUsageChannel {
  provider?: string
  channel?: string
  totals?: Partial<JetHubUsageTotals>
  [key: string]: unknown
}

/** 本机 OpenAI 网关状态（**全部由插件给出，前端只读不判**）。 */
export interface JetHubGatewayStatus {
  enabled: boolean
  running: boolean
  /** 被 `DSH_OPENAI_GATEWAY_ENABLED` 停用 —— 界面上改开关也不会让它监听端口。 */
  blockedByEnv: boolean
  address: string | null
  apiKey: string | null
  models?: Array<{ id: string; provider: string; model: string; name: string }>
}

export interface JetHubCreditsAccount {
  accountId?: string
  nickname?: string
  balance?: number
  unit?: string
  [key: string]: unknown
}

export interface JetHubCredits {
  accounts: JetHubCreditsAccount[]
  /** 余额统计窗口（天），插件给出（默认 15）。 */
  windowDays?: number
}

/** `credits.claimAll` 的汇总（按单位分列，不得跨单位求和）。 */
export interface JetHubClaimSummary {
  claimed: number
  totalCredit: number
  alreadyClaimed: number
  inactive: number
  failed: number
  coversToday: number
  totalByUnit: Record<string, number>
}

/** 徽标显示偏好（与插件 `BADGE_PREFERENCES` 逐字一致）。 */
export type JetHubBadgePreference = 'auto' | 'subscription' | 'credits'

/**
 * `usage.badge` 的读数。
 *
 * ⚠️ `accounts` 只含**启用**账号（停用账号不计入合计），`disabledCount` 单列 ——
 * 这是插件端点的既定语义，界面不要自己再去过滤。
 */
export interface JetHubBadgeReading {
  provider: string
  generatedAt: number
  /** 由宿主侧 TTL 缓存直接给出的读数（插件会标出来）。 */
  cached?: boolean
  accounts: Array<Record<string, unknown>>
  disabledCount?: number
  windowDays?: number
  /** 仅订阅型渠道（如 Cline）才有。 */
  subscription?: { kind?: string; accounts?: Array<Record<string, unknown>> }
  preference?: string
  autoCheckin?: Record<string, unknown>
}

/**
 * 新人任务 / 登录奖励（`onboarding.status`）。
 *
 * ⚠️ 插件返回的是**三个平行 Record**（`tasks` 完成状态 / `titles` 展示名 / `points` 分值），
 * 不是任务对象数组 —— store 把它们合成这里的行数组供界面遍历。
 */
export interface JetHubOnboardingTask {
  key: string
  title: string
  claimed: boolean
  points?: number
}

export interface JetHubOnboarding {
  provider: string
  accountId: string
  tasks: JetHubOnboardingTask[]
  /** 累计已领（Raccoon 幂等：已领过也报累计值，不是 0）。 */
  earned?: number
  total?: number
}

/** `backup.import` 的回执（插件逐项给出的落库统计）。 */export interface JetHubImportResult {
  credentialsImported: number
  accountsImported: number
  /** ⚠️ 是**数组**（被跳过的条目明细），不是计数 —— 真机确认 `skipped: []`。 */
  skipped: unknown[]
  expiredAccounts: number
  missingCredentials: number
}

export interface JetHubLoginSession {
  provider: string
  accountId: string
  /** 交给用户在浏览器打开的授权地址（插件对 buddy 系不再自己开浏览器）。 */
  loginUrl: string
  status: JetHubLoginStatus
  message?: string
  startedAt: number
  /** 轮询次数（诊断用）。 */
  polls: number
}

export const EMPTY_STATUS: JetHubProviderStatus = {
  models: { total: 0, disabled: 0 },
  accounts: { total: 0, enabled: 0 },
  closed: false,
}

/** store 数据字段的显式契约（动作经各消费方本地接口收口）。 */

export interface JetHubData {
  pluginName: string
  routes: JetHubProviderRoute[]
  statuses: Record<string, JetHubProviderStatus>
  accounts: JetHubAccount[]
  loading: boolean
  error: string
  notReady: string
  pending: string
  models: JetHubModel[]
  modelsLoading: boolean
  login: JetHubLoginSession | null
  usage: JetHubUsageTotals | null
  usageChannels: JetHubUsageChannel[]
  usageHistory: Array<Record<string, unknown>>
  usageLoading: boolean
  gateway: JetHubGatewayStatus | null
  gatewayLoading: boolean
  gatewayConfigEnabled: boolean
  credits: Record<string, JetHubCredits> | null
  creditsLoading: boolean
  backupStatus: { accounts: number; withoutExpiry: number } | null
  backupBusy: boolean
  backupWarnings: string[]
  backupResult: JetHubImportResult | null
  badge: JetHubBadgeReading | null
  badgeLoading: boolean
  badgeFailed: boolean
  badgeError: string
  badgeProvider: string
  badgePreference: JetHubBadgePreference
  autoCheckin: { enabled: boolean; lastDate?: string; ranToday?: boolean; running?: boolean; lastResult?: string } | null
  permanentLocks: Record<string, { locked: boolean; windowDays?: number }>
  clineQuota: { accounts: Array<Record<string, unknown>> } | null
  clineQuotaLoading: boolean
  clineRequestLog: Array<Record<string, unknown>>
  clineRequestLogAccount: string
  clineRequestLogLoading: boolean
  onboarding: JetHubOnboarding | null
  onboardingLoading: boolean
  providerOrder: string[]
}

/**
 * 动作面的类型由初始izer 的返回值**自动**推导，而不是各视图各写一份声明。
 *
 * 事故背景：`JetHubView` 自己声明了一个 28 成员的 `JetHubStoreApi`，用
 * `as unknown as` 把 store 塞进去，而它实际消费 74 个成员；其中
 * `openProviders/closedProviders/accountTotal/accountEnabled` 在 store 里是
 * **派生函数**，视图却当数组用 → 一进 `/plugins/<name>/jet-hub` 就
 * `is not iterable`（tsc 因为 cast 完全没看见）。
 *
 * 现在 store 的类型就是它的真实形状，视图直接 `useJetHubStore()`：
 * 少一个成员、把函数当数组，`tsc` 当场报错。
 */
export type JetHubSet = (partial: Partial<JetHubData> | ((state: JetHubData) => Partial<JetHubData>)) => void
export type JetHubGet = () => JetHubData
