/**
 * components/jetHub/ProviderPanel.tsx — 渠道面板：头部动作、模型列表、Cline、积分、
 * 登录会话、账号列表。
 *
 * 从 `views/JetHubView.tsx` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * ## 为什么这一块不再往下切
 *
 * 面板头、模型列表、账号列表、Cline、新人任务、积分、登录会话共享
 * `current` / `currentStatus` / `currentAccounts` / 8 个能力门控。切成子面板会把
 * 这 12 个值当 props 传两遍，且「改一个账号 → 上方积分和下方列表同时变」这层
 * 因果关系会在代码里断开。
 *
 * ## 为什么收整个 store 而不是逐项 props
 *
 * 父组件已经调用 `useJetHubStore()`，传 `store` 引用不会引入第二份状态。
 * 逐项传会写出 20+ 个 prop，且下次 store 加成员要改两处。
 *
 * ## 登录会话并入本文件（方案确认过）
 *
 * 授权成功后账号出现在**下面**的列表里——这是同一渠道、同一面板内的因果链，
 * 拆开会让它断掉。所以「等待授权 → 账号出现」留在同一个组件里。
 */

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { disablingLeavesNoEnabledAccount } from '@/utils/jetHub/account-model-link.js'
import { toErrorMessage } from '@/utils/error'
import { ActButton, KVList } from '@/components/jetHub/primitives'
import { clineLogTail, clineQuotaLine, creditLine, fmtExpiry, fmtNumber, fmtTs } from '@/components/jetHub/format'
import { OpenCodePanel } from '@/components/jetHub/OpenCodePanel'
import {
  supportsAccountTest,
  supportsCreditBalance,
  supportsDailyCheckin,
  supportsOnboardingTasks,
  supportsPermanentLock,
  supportsRateLimit,
  supportsSubscriptionQuota,
  permanentLockCopy,
} from '@/utils/jetHub/credits-capabilities.js'
import type { JetHubAccount, JetHubStore } from '@/stores/jetHub'

interface RouteItem {
  id: string
  name: string
}

interface ProviderStatus {
  models: { total: number; disabled: number }
  accounts: { total: number; enabled: number }
  closed: boolean
}

export function ProviderPanel({
  store,
  current,
  currentStatus,
  currentAccounts,
  guard,
  onNotice,
  onClaimSummary,
  claimSummary,
}: {
  store: JetHubStore
  current: RouteItem
  currentStatus: ProviderStatus
  currentAccounts: JetHubAccount[]
  guard: (label: string, task: () => Promise<unknown>) => Promise<void>
  onNotice: (message: string) => void
  onClaimSummary: (summary: Record<string, unknown> | null) => void
  claimSummary: Record<string, unknown> | null
}) {
  // 跨面板共用的回调，解构成本名：动作体与拆分前逐字相同。
  const setNotice = onNotice
  const setClaimSummary = onClaimSummary

  // OpenCode 专属（代理编辑嵌在账号行内，只能留在本组件）
  const [proxyEditing, setProxyEditing] = useState('')
  const [proxyDraft, setProxyDraft] = useState('')
  const [proxyTestResult, setProxyTestResult] = useState<Record<string, string>>({})

  const currentCredits = store.credits?.[current.id]
  const isOpencode = current.id === 'opencode'

  // 能力门控：一律走搬运过来的能力矩阵，不自己写 provider === 'xxx'
  const providerId = current.id
  const canCreditBalance = supportsCreditBalance(providerId)
  const canDailyCheckin = supportsDailyCheckin(providerId)
  const canOnboarding = supportsOnboardingTasks(providerId)
  const canSubscriptionQuota = supportsSubscriptionQuota(providerId)
  const canRateLimit = supportsRateLimit(providerId)
  const canAccountTest = supportsAccountTest(providerId)
  const isCline = canSubscriptionQuota
  const canPermanentLock = supportsPermanentLock(providerId)
  const permanentLockState = store.permanentLocks?.[current.id]
  const permanentLockText = permanentLockCopy(providerId, permanentLockState?.windowDays)

  // ── Cline / 新人任务 ──
  function openClineQuota() {
    void guard('读取订阅额度', () => store.loadClineQuota())
  }

  function openClineLog(accountId: string) {
    void guard('读取请求日志', () => store.loadClineRequestLog(accountId, 50))
  }

  function openOnboarding(accountId: string) {
    if (!current) return
    void guard('读取任务状态', () => store.loadOnboarding(current.id, accountId))
  }

  async function claimOnboarding(accountId: string) {
    if (!current) return
    const id = current.id
    await guard('领取奖励', async () => {
      const res = (await store.claimOnboarding(id, accountId)) as { earned?: number }
      setNotice(`领取完成${typeof res?.earned === 'number' ? `，累计 ${res.earned}` : ''}`)
    })
  }

  async function togglePermanentLock() {
    if (!current) return
    const id = current.id
    const next = !(permanentLockState?.locked ?? false)
    await guard(next ? '锁定永久积分' : '解锁永久积分', async () => {
      const state = (await store.setPermanentLock(id, next)) as { locked?: boolean }
      setNotice(state?.locked ? permanentLockText.lockedNotice : permanentLockText.unlockedNotice)
    })
  }

  // ── Token 用量（直接 callJetHub） ──

  // ── 本机网关 ──

  // ── 积分 ──
  function refreshCredits() {
    if (!current) return
    void guard('刷新积分', () => store.loadCredits(current.id))
  }

  async function claimCredits() {
    if (!current) return
    const id = current.id
    await guard('一键领取积分', async () => {
      const res = (await store.claimCredits(id)) as { summary?: Record<string, unknown> }
      const summary = res?.summary ?? null
      setClaimSummary(summary)
      if (summary) {
        const units = Object.entries((summary.totalByUnit as Record<string, unknown>) ?? {})
          .filter(([, v]) => Number(v) > 0)
          .map(([unit, v]) => `${fmtNumber(v)} ${unit}`)
          .join(' + ')
        setNotice(`领取完成：${summary.claimed} 个账号${units ? `，合计 ${units}` : ''}`)
      }
    })
  }

  // ── 备份与迁移 ──

  // ── OpenCode 专属动作 ──
  async function addAnonymousChannel() {
    await guard('添加匿名通道', async () => {
      const res = (await store.addOpencodeAnonymous()) as { accountId: string }
      setNotice(`已添加匿名通道 ${res?.accountId}（按出口 IP 限额，多配代理才能多分支）`)
    })
  }

  function openProxyEditor(accountId: string) {
    setProxyEditing(accountId)
    setProxyDraft('')
  }

  async function saveProxy(accountId: string) {
    await guard('设置出口代理', async () => {
      const res = (await store.setOpencodeProxy(accountId, proxyDraft.trim())) as { label: string }
      setNotice(`代理已设置为 ${res?.label ?? '直连'}`)
      setProxyEditing('')
      setProxyDraft('')
    })
  }

  async function testProxy(accountId: string) {
    await guard('测试代理', async () => {
      const res = (await store.testOpencodeProxy(proxyDraft.trim())) as { exitIp: string; country: string; latencyMs: number }
      setProxyTestResult((prev) => ({
        ...prev,
        [accountId]: `出口 ${res?.exitIp}${res?.country ? ` (${res.country})` : ''} · ${res?.latencyMs}ms`,
      }))
    })
  }

  async function rotateFingerprint(accountId: string) {
    await guard('轮换指纹', async () => {
      const res = (await store.rotateOpencodeFingerprint(accountId)) as { generation: number }
      setNotice(`指纹已轮换到第 ${res?.generation} 代（仅防关联，不增加配额）`)
    })
  }

  // ── 批量 / 排序 / 账号更新 ──
  async function retestAll() {
    await guard('重测全部账号', async () => {
      const res = (await store.retestAllAccounts()) as { clearedCount?: number }
      setNotice(`重测完成${res?.clearedCount ? `，清掉 ${res.clearedCount} 个限流标记` : ''}`)
    })
  }

  function retestOne(accountId: string) {
    void guard('重测账号', () => store.retestAccount(accountId))
  }

  async function resetAllLimits() {
    await guard('全部重置限流', async () => {
      const res = (await store.resetAllRateLimits()) as { clearedCount?: number; accountCount?: number }
      setNotice(`已清空 ${res?.clearedCount ?? 0} 个限流标记（共 ${res?.accountCount ?? 0} 个账号）`)
    })
  }

  async function toggleAccountEnabled(account: { id: string; enabled?: boolean }) {
    const provider = current?.id ?? ''
    const enabling = account.enabled === false
    const leavesNone = !enabling && disablingLeavesNoEnabledAccount(store.accounts, account.id, provider)
    let alsoDisableModels = false
    if (leavesNone) {
      alsoDisableModels = await confirmAction({
        title: '停用账号',
        message:
          `停用后 ${current?.name ?? provider} 不再有任何启用账号，但它的模型仍会留在模型选择器里` +
          '（插件门控刻意不看启用状态）。是否同时关闭该渠道的全部模型？',
        confirmText: '同时关闭模型',
        cancelText: '只停用账号',
      })
    }
    await guard(enabling ? '启用账号' : '停用账号', async () => {
      await store.updateAccount(account.id, { enabled: enabling })
      if (leavesNone && alsoDisableModels) await store.setAllModelsDisabled(provider, true)
    })
  }

  async function renameAccount(account: { id: string; nickname?: string }) {
    const next = window.prompt('账号备注名', String(account.nickname ?? ''))
    if (next === null) return
    await guard('重命名账号', () => store.updateAccount(account.id, { nickname: next.trim() }))
  }

  async function moveAccount(accountId: string, delta: number) {
    const provider = current?.id
    if (!provider) return
    const ids = store.accountsOf(provider).map((item) => String(item.id))
    const from = ids.indexOf(accountId)
    const to = from + delta
    if (from < 0 || to < 0 || to >= ids.length) return
    const next = [...ids]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    await guard('调整账号顺序', () => store.reorderAccounts(provider, next))
  }

  function moveProviderItem(delta: number) {
    if (!current) return
    void guard('调整渠道顺序', () => store.moveProvider(current.id, delta))
  }

  async function setAllModels(disabled: boolean) {
    if (!current) return
    const id = current.id
    if (disabled) {
      const ok = await confirmAction({
        message: `确定停用 ${current.name} 的全部模型？它们会从 Maxma 的模型选择器里消失（可随时重新启用）。`,
        danger: true,
        confirmText: '停用',
      })
      if (!ok) return
    }
    await guard(disabled ? '停用全部模型' : '启用全部模型', () => store.setAllModelsDisabled(id, disabled))
  }

  function clearDead() {
    if (!current) return
    void guard('清理失效标记', async () => {
      await store.clearDeadModels(current.id)
      setNotice('已清理「上游失效」标记')
    })
  }

  // ── 渠道 / 模型 / 账号动作 ──
  async function toggleProvider() {
    if (!current || !currentStatus) return
    const next = !currentStatus.closed
    await guard(next ? '关闭渠道' : '打开渠道', () => store.setProviderEnabled(current.id, !next))
  }

  function toggleModel(modelId: string, disabled: boolean) {
    if (!current) return
    void guard(disabled ? '停用模型' : '启用模型', () => store.setModelDisabled(current.id, modelId, disabled))
  }

  function testAccount(accountId: string) {
    void guard('账号测试', () => store.testAccount(accountId))
  }

  function refreshAccount(accountId: string) {
    void guard('凭据续期', () => store.refreshAccount(accountId))
  }

  async function removeAccount(accountId: string) {
    if (!(await confirmAction({
      message: `确定删除账号 ${accountId}？该账号的凭据会被一并移除，且无法恢复。`,
      danger: true,
      confirmText: '删除',
    }))) return
    await guard('删除账号', () => store.deleteAccount(accountId))
  }

  async function resetRateLimits() {
    await guard('重置限流', async () => {
      const result = (await store.resetRateLimits()) as { clearedCount?: number }
      setNotice(`已清空 ${result?.clearedCount ?? 0} 个限流标记`)
    })
  }

  // ── 浏览器授权登录 ──
  async function newAccount() {
    if (!current) return
    setNotice('')
    try {
      await store.beginLogin(current.id)
    } catch (e) {
      setNotice(`发起登录失败：${toErrorMessage(e)}`)
    }
  }

  function cancelLogin() {
    store.cancelLogin()
  }

  async function copyLoginUrl() {
    const url = store.login?.loginUrl
    if (!url) return
    try {
      await navigator.clipboard?.writeText(url)
      setNotice('登录链接已复制')
    } catch {
      setNotice('复制失败，请手动选中链接复制')
    }
  }
  return (
    <>
            <>
              {/* 面板头 */}
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="nd-title-sm">{current.name}</h2>
                  <p className="mt-1 font-mono text-micro text-muted-foreground">
                    模型 {currentStatus.models.total}（停用 {currentStatus.models.disabled}）· 账号 {currentStatus.accounts.enabled}/{currentStatus.accounts.total}
                    {currentStatus.closed && <span className="ml-2 font-mono text-micro text-muted-foreground">已关闭</span>}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {!isOpencode ? (
                    <Button
                      size="xs"
                      disabled={!store.canLogin(current.id) || store.pending === `login:${current.id}` || store.login?.status === 'waiting'}
                      title={store.canLogin(current.id) ? '在浏览器中完成授权后，账号会自动加入该渠道' : `${current.id} 不支持浏览器授权登录（它有自己的接入口）`}
                      onClick={() => void newAccount()}
                    >
                      新建账号
                    </Button>
                  ) : (
                    <Button size="xs" disabled={store.pending === 'opencode:anon'} title="匿名通道 = 池里一条 api_key 为 public 的普通条目" onClick={() => void addAnonymousChannel()}>
                      添加匿名通道
                    </Button>
                  )}
                  <ActButton disabled={store.pending === `provider:${current.id}`} title={currentStatus.closed ? '重新打开该渠道的自动选号' : '关闭该渠道的自动选号（已登录账号保留）'} onClick={() => void toggleProvider()}>
                    {currentStatus.closed ? '打开渠道' : '关闭渠道'}
                  </ActButton>
                  {canRateLimit && (
                    <>
                      <ActButton disabled={store.pending === 'reset-all'} title="清空插件记录的全部限流冷却标记" onClick={() => void resetRateLimits()}>重置限流</ActButton>
                      <ActButton disabled={store.pending === 'reset-all-accounts'} title="清空全部账号的限流冷却" onClick={() => void resetAllLimits()}>全部重置限流</ActButton>
                      <ActButton disabled={store.pending === 'retest-all'} title="逐个重测该渠道全部账号，并清掉已恢复的限流标记" onClick={() => void retestAll()}>重测全部</ActButton>
                    </>
                  )}
                  <ActButton disabled={store.pending === 'provider-order'} title="上移该渠道（顺序即插件的自动选号优先级）" ariaLabel="上移渠道" onClick={() => moveProviderItem(-1)}>↑</ActButton>
                  <ActButton disabled={store.pending === 'provider-order'} title="下移该渠道" ariaLabel="下移渠道" onClick={() => moveProviderItem(1)}>↓</ActButton>
                  {canPermanentLock && (
                    <ActButton
                      active={permanentLockState?.locked}
                      disabled={store.pending === `permanent-lock:${current.id}`}
                      title={permanentLockState?.locked ? permanentLockText.lockedTitle : permanentLockText.lockTitle}
                      onClick={() => void togglePermanentLock()}
                    >
                      {permanentLockState?.locked ? '已锁定永久积分' : '锁定永久积分'}
                    </ActButton>
                  )}
                  <ActButton disabled={Boolean(store.modelsLoading)} onClick={() => void store.loadModels(current.id)}>
                    {store.modelsLoading ? '读取中…' : store.models?.length ? '重新读取模型' : '显示模型列表'}
                  </ActButton>
                  {(store.models?.length ?? 0) > 0 && (
                    <>
                      <ActButton disabled={store.pending === `models-all:${current.id}`} onClick={() => void setAllModels(true)}>全部停用</ActButton>
                      <ActButton disabled={store.pending === `models-all:${current.id}`} onClick={() => void setAllModels(false)}>全部启用</ActButton>
                      <ActButton disabled={store.pending === `models-clear:${current.id}`} title="清理「上游失效」标记，让被误判的模型重新可用" onClick={clearDead}>清理失效</ActButton>
                    </>
                  )}
                </div>
              </div>

              {/* 模型列表 */}
              {(store.models?.length ?? 0) > 0 && (
                <ul className="flex flex-col gap-1">
                  {store.models.map((model) => (
                    <li key={model.id} className={cn('flex items-center justify-between gap-2 border-b border-[var(--nd-rule)] py-2.5 text-ui', (model.disabled || model.dead) && 'opacity-60')}>
                      <span className="text-foreground">{model.name || model.id}</span>
                      <span className="flex items-center gap-2">
                        {model.disabled && <span className="font-mono text-micro text-muted-foreground">已停用</span>}
                        {model.dead && <span className="font-mono text-micro text-destructive">上游失效</span>}
                        <ActButton disabled={store.pending === `model:${model.id}`} onClick={() => toggleModel(model.id, !model.disabled)}>
                          {model.disabled ? '启用' : '停用'}
                        </ActButton>
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              <h3 className="nd-section-title">账号 ({currentAccounts.length})</h3>

              {/* Cline 订阅额度 */}
              {isCline && (
                <div className="border-t border-[var(--nd-rule)] pt-4">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="nd-section-title">订阅额度</h3>
                    <ActButton disabled={Boolean(store.clineQuotaLoading)} onClick={openClineQuota}>{store.clineQuotaLoading ? '读取中…' : '读取额度'}</ActButton>
                  </div>
                  {store.clineQuota?.accounts?.length ? (
                    <KVList items={store.clineQuota.accounts.map((row: Record<string, unknown>, idx: number) => [
                      String(row.nickname || row.accountId || `账号 ${idx + 1}`),
                      clineQuotaLine(row),
                    ] as [string, string])} />
                  ) : (
                    <p className="font-mono text-micro text-muted-foreground">暂无额度读数（需要该渠道已登录账号，且插件已拉到订阅信息）。</p>
                  )}
                </div>
              )}

              {/* Cline 请求日志 */}
              {isCline && (store.clineRequestLog?.length || store.clineRequestLogAccount) && (
                <div className="border-t border-[var(--nd-rule)] pt-4">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="nd-section-title">请求日志 · {store.clineRequestLogAccount}</h3>
                    <ActButton onClick={() => store.clearAccountDetail()}>关闭</ActButton>
                  </div>
                  <p className="mb-2 font-mono text-micro text-muted-foreground">
                    这是<strong>插件自己发出的请求流水</strong>（进程内存，重启即丢），不是官方用量接口 —— 请勿用它对外对账。失败行会与成功行一起列出，那是排查「为什么没回复」的第一线索。
                  </p>
                  {store.clineRequestLog?.length ? (
                    <ul className="flex flex-col gap-1">
                      {store.clineRequestLog.map((row, idx) => (
                        <li key={idx} className={cn('flex flex-wrap justify-between gap-2 border-b border-[var(--nd-rule)] py-2.5 font-mono text-micro', Boolean(row.error) && 'text-destructive')}>
                          <span>{fmtTs(row.ts)}</span>
                          <span>{String(row.upstream || row.model || '—')}</span>
                          <span>{clineLogTail(row)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="font-mono text-micro text-muted-foreground">该账号还没有请求记录。</p>
                  )}
                </div>
              )}

              {/* Loomy / Raccoon 新人任务 · 登录奖励 */}
              {canOnboarding && store.onboarding && (
                <div className="border-t border-[var(--nd-rule)] pt-4">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="nd-section-title">
                      {current?.id === 'raccoon' ? '登录奖励' : '新人任务'} · {store.onboarding.accountId}
                    </h3>
                    <ActButton onClick={() => store.clearAccountDetail()}>关闭</ActButton>
                  </div>
                  {store.onboarding.tasks.length ? (
                    <KVList items={store.onboarding.tasks.map((task: { title: string; claimed?: boolean; points?: number }) => [
                      task.title,
                      `${task.claimed ? '已领取' : '可领取'}${typeof task.points === 'number' ? ` · ${task.points} 分` : ''}`,
                    ] as [string, string])} />
                  ) : (
                    <p className="font-mono text-micro text-muted-foreground">该账号暂无可展示的任务。</p>
                  )}
                  {typeof store.onboarding.earned === 'number' && (
                    <p className="mt-1 font-mono text-micro text-muted-foreground">
                      累计已领：{store.onboarding.earned}{typeof store.onboarding.total === 'number' ? ` / ${store.onboarding.total}` : ''}
                    </p>
                  )}
                </div>
              )}

              {/* OpenCode 手动粘贴 API key */}
              {isOpencode && <OpenCodePanel store={store} guard={guard} onNotice={setNotice} />}

              {/* 积分 */}
              {(canCreditBalance || canDailyCheckin) && (
                <div className="border-t border-[var(--nd-rule)] pt-4">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="nd-section-title">积分</h3>
                    <div className="flex gap-2">
                      {canCreditBalance && <ActButton disabled={Boolean(store.creditsLoading)} onClick={refreshCredits}>{store.creditsLoading ? '读取中…' : '刷新积分'}</ActButton>}
                      {canDailyCheckin && (
                        <Button size="xs" disabled={store.pending === `claim:${current.id}`} title="领取该渠道当天的积分（按账号逐个执行）" onClick={() => void claimCredits()}>
                          {store.pending === `claim:${current.id}` ? '领取中…' : '一键领取积分'}
                        </Button>
                      )}
                    </div>
                  </div>
                  {currentCredits?.accounts?.length ? (
                    <KVList items={currentCredits.accounts.map((entry, idx) => [
                      String(entry.nickname || entry.accountId || `账号 ${idx + 1}`),
                      creditLine(entry as Record<string, unknown>),
                    ] as [string, string])} />
                  ) : (
                    <p className="font-mono text-micro text-muted-foreground">
                      暂无可展示的余额{currentCredits?.windowDays ? `（统计窗口 ${currentCredits.windowDays} 天）` : ''}。该渠道还没有登录账号，或插件侧尚未统计到。
                    </p>
                  )}
                  {claimSummary && (
                    <p className="mt-2 font-mono text-micro text-muted-foreground">
                      上次领取：{String(claimSummary.claimed)} 个账号 · 已领 {String(claimSummary.alreadyClaimed)} · 不适用 {String(claimSummary.inactive)} · 失败 {String(claimSummary.failed)}
                    </p>
                  )}
                </div>
              )}

              {/* 浏览器授权登录会话 */}
              {store.login && store.login.provider === current.id && (
                <div className="border-l-2 border-link bg-[var(--nd-brand-wash)] py-3 pl-4">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-ui font-semibold text-foreground">{store.login.status === 'waiting' ? '等待浏览器授权…' : '登录会话'}</span>
                    {store.login.status === 'waiting' && <span className="font-mono text-micro text-muted-foreground">已轮询 {store.login.polls} 次</span>}
                  </div>
                  <p className="font-mono text-micro text-muted-foreground">插件可能已自动打开系统浏览器。若没有，请手动打开下面的链接完成授权；授权成功后该账号会自动出现在列表里。</p>
                  <div className="mt-2 flex items-center gap-2">
                    <a href={store.login.loginUrl} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate font-mono text-micro text-link hover:underline">{store.login.loginUrl}</a>
                    <ActButton onClick={() => void copyLoginUrl()}>复制</ActButton>
                  </div>
                  {store.login.message && <p className="mt-1 font-mono text-micro text-muted-foreground">{store.login.message}</p>}
                  <div className="mt-2 flex gap-2">
                    {store.login.status === 'waiting' ? (
                      <ActButton onClick={cancelLogin}>取消登录</ActButton>
                    ) : (
                      <ActButton onClick={() => store.dismissLogin()}>关闭</ActButton>
                    )}
                  </div>
                </div>
              )}

              {/* 账号列表 */}
              {currentAccounts.length ? (
                <ul className="flex flex-col gap-2">
                  {currentAccounts.map((account) => (
                    <li key={account.id} className="border-t border-[var(--nd-rule)] pt-4">
                      <div className="mb-1 flex flex-wrap items-center gap-2">
                        <span className="text-ui font-medium text-foreground">{account.nickname || account.id}</span>
                        <span className="font-mono text-micro text-muted-foreground">{account.id}</span>
                      </div>
                      <div className="mb-2 flex flex-wrap items-center gap-2 font-mono text-micro text-muted-foreground">
                        <span>有效期：{fmtExpiry(account as unknown as Record<string, unknown>)}</span>
                        {account.enabled === false && <span className="font-mono text-micro text-muted-foreground">已停用</span>}
                        {account.refreshable === false && <span className="font-mono text-micro text-destructive">不可续期</span>}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {canRateLimit && (
                          <ActButton disabled={store.pending === `retest:${account.id}`} title="重测该账号并清掉已恢复的限流标记" onClick={() => retestOne(account.id)}>重测</ActButton>
                        )}
                        <ActButton disabled={store.pending === `update:${account.id}`} title={account.enabled === false ? '启用该账号（参与自动选号）' : '停用该账号（不参与自动选号）'} onClick={() => void toggleAccountEnabled(account)}>
                          {account.enabled === false ? '启用' : '停用'}
                        </ActButton>
                        <ActButton disabled={store.pending === `update:${account.id}`} title="修改账号备注名" onClick={() => void renameAccount(account)}>改名</ActButton>
                        <ActButton title="上移（提高自动选号优先级）" ariaLabel="上移账号" onClick={() => void moveAccount(String(account.id), -1)}>↑</ActButton>
                        <ActButton title="下移" ariaLabel="下移账号" onClick={() => void moveAccount(String(account.id), 1)}>↓</ActButton>
                        {isCline && (
                          <ActButton disabled={Boolean(store.clineRequestLogLoading)} title="查看该账号最近发出的请求流水" onClick={() => openClineLog(String(account.id))}>请求日志</ActButton>
                        )}
                        {canOnboarding && (
                          <>
                            <ActButton disabled={Boolean(store.onboardingLoading) || store.pending === `onboarding:${account.id}`} title={current?.id === 'raccoon' ? '查看一次性登录奖励的领取状态' : '查看新人任务与领取状态'} onClick={() => openOnboarding(String(account.id))}>
                              {current?.id === 'raccoon' ? '登录奖励' : '新人任务'}
                            </ActButton>
                            <Button size="xs" disabled={store.pending === `onboarding:${account.id}`} title="领取该账号可领的奖励" onClick={() => void claimOnboarding(String(account.id))}>领取</Button>
                          </>
                        )}
                        {isOpencode && (
                          <>
                            <ActButton title="设置该账号的出口代理（HTTP/SOCKS5；留空 = 直连）" onClick={() => (proxyEditing === account.id ? setProxyEditing('') : openProxyEditor(account.id))}>代理</ActButton>
                            <ActButton disabled={store.pending === `opencode:fp:${account.id}`} title="轮换指纹（仅防关联，不增加配额）" onClick={() => void rotateFingerprint(account.id)}>换指纹</ActButton>
                          </>
                        )}
                        {canAccountTest && (
                          <ActButton disabled={store.pending === `test:${account.id}`} title="测试该账号的连通性与凭据有效性" onClick={() => testAccount(account.id)}>测试</ActButton>
                        )}
                        <ActButton disabled={store.pending === `refresh:${account.id}`} title="立即续期该账号凭据" onClick={() => refreshAccount(account.id)}>续期</ActButton>
                        <ActButton variant="destructive" disabled={store.pending === `delete:${account.id}`} title="删除该账号（凭据一并移除，不可恢复）" onClick={() => void removeAccount(account.id)}>删除</ActButton>
                      </div>
                      {isOpencode && proxyEditing === account.id && (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <Input value={proxyDraft} placeholder="http://user:pass@host:port 或 socks5://host:port（留空 = 直连）" aria-label="出口代理地址" onChange={(e) => setProxyDraft(e.target.value)} className="max-w-sm" />
                          <Button size="xs" onClick={() => void saveProxy(account.id)}>保存</Button>
                          <ActButton disabled={store.pending === `opencode:test:${proxyDraft}`} onClick={() => void testProxy(account.id)}>测试</ActButton>
                          {proxyTestResult[account.id] && <span className="font-mono text-micro text-muted-foreground">{proxyTestResult[account.id]}</span>}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-meta text-muted-foreground">
                  {store.canLogin(current.id) ? (
                    <>该渠道还没有登录账号。点上方<strong>新建账号</strong>，插件会打开浏览器完成授权。</>
                  ) : (
                    <>{current.id} 不使用浏览器授权登录（它有自己的接入口，尚未接入）。</>
                  )}
                </p>
              )}
            </>
    </>
  )
}
