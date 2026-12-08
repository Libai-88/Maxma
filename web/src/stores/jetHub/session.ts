/**
 * stores/jetHub/session.ts — 登录会话与徽标轮询。
 *
 * 从 `stores/jetHub.ts` 拆出（体量棘轮）。**函数体逐字未改**，只是搬家。
 *
 * 为什么这两组在一起，且单独成文件：它们是 store 里**唯一持有闭包可变状态**的两组——
 *
 * - `loginSeq` / `settleResolve` / `settlePromise`：登录会话的世代号与「走到终态」的信号
 * - `badgeTimer`：60 秒轮询的定时器
 *
 * 这两份状态必须与读写它们的函数同文件。拆成「状态模块 + 动作模块」会造出第二份，
 * 线上表现为「取消登录后轮询还在跑」或「上一个登录会话的信号永远等不到」——
 * 类型系统看不见这类错误。
 *
 * 两组都是「长生命周期后台任务」，都必须在页面卸载时停，所以放一起。
 */

import { callJetHub } from '@/api'
import { toErrorMessage } from '@/utils/error'

import { LOGIN_CAPABLE_PROVIDERS } from './types'
import type {
  JetHubBadgePreference,
  JetHubBadgeReading,
  JetHubLoginSession,
} from './types'
import type { JetHubContext } from './context'

export function createSessionActions(ctx: JetHubContext) {
  const { set, get, run, refresh, refreshChatModels } = ctx

  // ── 登录会话的世代号与终态信号 ──
  let loginSeq = 0
  let settleResolve: (() => void) | null = null
  let settlePromise: Promise<void> = Promise.resolve()

  function armSettle() {
    settlePromise = new Promise<void>((resolve) => {
      settleResolve = resolve
    })
  }

  function finishSettle() {
    settleResolve?.()
    settleResolve = null
  }

  /** 等待当前登录会话走到终态（界面用于「完成后刷新」，测试用于确定性等待）。 */
  function whenLoginSettled(): Promise<void> {
    return settlePromise
  }

  function canLogin(provider: string): boolean {
    return LOGIN_CAPABLE_PROVIDERS.has(provider)
  }

  function cancelLogin() {
    const curLogin = get().login
    if (curLogin && curLogin.status === 'waiting') {
      set({ login: { ...curLogin, status: 'cancelled', message: '已取消' } })
      loginSeq += 1
      finishSettle()
    }
  }

  /**
   * 开始一次登录会话：拿授权地址后**立即返回**（界面马上能显示链接），
   * 轮询在后台跑，状态变化反映到 `login`。
   */
  async function beginLogin(
    provider: string,
    options?: { intervalMs?: number; timeoutMs?: number },
  ): Promise<JetHubLoginSession> {
    const intervalMs = options?.intervalMs ?? 2000
    const timeoutMs = options?.timeoutMs ?? 5 * 60 * 1000

    if (!canLogin(provider)) {
      const session: JetHubLoginSession = {
        provider,
        accountId: '',
        loginUrl: '',
        status: 'error',
        message: `该渠道不支持浏览器授权登录（${provider}）`,
        startedAt: Date.now(),
        polls: 0,
      }
      set({ login: session })
      return session
    }

    armSettle()
    const started = await run(`login:${provider}`, () =>
      callJetHub<{ accountId: string; loginUrl: string }>('account.create', { provider }),
    )

    const session: JetHubLoginSession = {
      provider,
      accountId: started?.accountId ?? '',
      loginUrl: started?.loginUrl ?? '',
      status: 'waiting',
      startedAt: Date.now(),
      polls: 0,
    }
    set({ login: session })
    const seq = (loginSeq += 1)

    void pollLoginUntilDone(session.accountId, intervalMs, timeoutMs, seq)
    return session
  }

  async function pollLoginUntilDone(accountId: string, intervalMs: number, timeoutMs: number, seq: number) {
    if (!accountId) {
      const noAccount = get().login
      if (noAccount) set({ login: { ...noAccount, status: 'error', message: '插件未返回 accountId' } })
      finishSettle()
      return
    }
    const deadline = Date.now() + timeoutMs
    let failures = 0

    try {
      // 先立即轮询一次：短流程（已授权）不必等一个间隔。
      for (;;) {
        if (seq !== loginSeq) return // 已被取消或被新会话取代
        if (Date.now() > deadline) {
          set({ login: get().login
            ? { ...get().login!, status: 'timeout', message: '等待授权超时，可重试或取消后重来' }
            : null })
          return
        }
        const current = get().login
        if (current) set({ login: { ...current, polls: current.polls + 1 } })
        try {
          const res = await callJetHub<{ done: boolean }>('login.poll', { accountId })
          failures = 0
          if (res?.done === true) {
            const doneLogin = get().login
            set({ login: doneLogin ? { ...doneLogin, status: 'done', message: '授权成功，账号已添加' } : null })
            await refresh()
            // 授权成功 → 新渠道模型可选（不 await：不阻塞登录会话收尾）
            void refreshChatModels()
            return
          }
        } catch (e) {
          // 单次轮询失败不终结会话：插件侧登录仍在后台进行。
          failures += 1
          if (failures >= 5) {
            set({ login: get().login
              ? { ...get().login!, status: 'error', message: toErrorMessage(e) }
              : null })
            return
          }
        }
        await new Promise((resolve) => setTimeout(resolve, intervalMs))
      }
    } finally {
      finishSettle()
    }
  }

  function dismissLogin() {
    set({ login: null })
  }

  /** 60 秒轮询的定时器（与 start/stop 同文件，见文件头）。 */
  let badgeTimer: ReturnType<typeof setInterval> | null = null

  async function loadBadgeProvider(provider: string, options?: { force?: boolean }) {
    const name = String(provider ?? '').trim()
    if (!name) return null
    set({ badgeProvider: name })
    if (!get().badge) set({ badgeLoading: true })
    set({ badgeError: '' })
    try {
      const reading = await callJetHub<JetHubBadgeReading>('usage.badge', {
        provider: name,
        ...(options?.force ? { force: true } : {}),
      })
      set({ badge: reading ?? null })
      set({ badgeFailed: false })
      if (reading?.preference) set({ badgePreference: normalizePreference(reading.preference) })
      return reading
    } catch (e) {
      // ⚠️ 保留上次读数：一次抖动不该让徽标变空（插件客户端同款行为）
      set({ badgeError: toErrorMessage(e) })
      if (!get().badge) set({ badgeFailed: true })
      throw e
    } finally {
      set({ badgeLoading: false })
    }
  }

  function normalizePreference(value: unknown): JetHubBadgePreference {
    return value === 'subscription' || value === 'credits' ? value : 'auto'
  }

  async function loadBadgePreference() {
    try {
      const res = await callJetHub<{ preference?: string }>('usage.badgePreference', {})
      set({ badgePreference: normalizePreference(res?.preference) })
    } catch {
      // 偏好读不到不是致命问题，回落 auto
    }
  }

  /** 切换徽标显示偏好（插件会拒绝非法值，界面只发三种之一）。 */
  async function setBadgePreference(preference: JetHubBadgePreference) {
    const res = await run('badge:preference', async () => {
      const saved = await callJetHub<{ preference?: string }>('usage.badgePreference', { preference })
      set({ badgePreference: normalizePreference(saved?.preference) })
      // 偏好影响折叠态那一行，立即重读
      if (get().badgeProvider) await loadBadgeProvider(get().badgeProvider, { force: true })
      return get().badgePreference
    })
    return res
  }

  /**
   * 开始 60 秒轮询（页面隐藏时跳过）。
   * @returns 停止函数。
   */
  function startBadgePolling(provider: string, intervalMs = 60_000) {
    stopBadgePolling()
    void loadBadgeProvider(provider).catch(() => {})
    badgeTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      void loadBadgeProvider(provider).catch(() => {})
    }, intervalMs)
    return stopBadgePolling
  }

  function stopBadgePolling() {
    if (badgeTimer) clearInterval(badgeTimer)
    badgeTimer = null
  }
  return {
    armSettle,
    finishSettle,
    whenLoginSettled,
    canLogin,
    cancelLogin,
    beginLogin,
    pollLoginUntilDone,
    dismissLogin,
    loadBadgeProvider,
    normalizePreference,
    loadBadgePreference,
    setBadgePreference,
    startBadgePolling,
    stopBadgePolling,
  }
}
