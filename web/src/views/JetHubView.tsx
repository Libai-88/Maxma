import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'

import { Button } from '@/components/ui/button'
import { useScrollFade } from '@/lib/useScrollFade'
import { toErrorMessage } from '@/utils/error'
import { useJetHubStore, type JetHubAccount } from '@/stores/jetHub'
import { RailRow } from '@/components/jetHub/primitives'
import { UsagePanel } from '@/components/jetHub/UsagePanel'
import { GatewayPanel } from '@/components/jetHub/GatewayPanel'
import { BackupPanel } from '@/components/jetHub/BackupPanel'
import { ProviderPanel } from '@/components/jetHub/ProviderPanel'
import { supportsCreditBalance, supportsPermanentLock } from '@/utils/jetHub/credits-capabilities.js'

/**
 * Jet Hub 管理界面（等价移植自 JetHubView.vue）。
 * 路由挂在 `/plugins/:name/jet-hub` 下，从插件详情页进入。
 * 渠道清单/状态/账号/模型/积分等一律走 useJetHubStore（其内部 RPC 均经
 * `callJetHub` → POST /api/jet-hub）；Token 用量面板直接用 callJetHub 读取账本。
 * 能力门控一律走搬运过来的 credits-capabilities 矩阵，不自己写 provider === 'xxx'。
 */

// jetHub store 由另一个 agent 同时产出（对外成员沿用旧 store 同名）。
// 这里按对外契约声明本视图消费的成员；未逐项声明的 action 走宽松类型，
// 以保证在 store 精确类型落地前本文件也能独立通过 tsc。
interface RouteItem {
  id: string
  name: string
}

interface ProviderStatus {
  models: { total: number; disabled: number }
  accounts: { total: number; enabled: number }
  closed: boolean
}

type AccountRow = JetHubAccount

export default function JetHubView() {
  const { name } = useParams<{ name: string }>()
  const pluginName = name ?? ''
  const store = useJetHubStore()
  const scrollRef = useScrollFade()

  const [selected, setSelected] = useState('')
  const [notice, setNotice] = useState('')
  const [showUsage, setShowUsage] = useState(false)
  const [showGateway, setShowGateway] = useState(false)
  const [showBackup, setShowBackup] = useState(false)
  const [claimSummary, setClaimSummary] = useState<Record<string, unknown> | null>(null)


  const allProviders: RouteItem[] = [...store.openProviders(), ...store.closedProviders()]
  const current: RouteItem | null = allProviders.find((item) => item.id === selected) ?? allProviders[0] ?? null
  const currentStatus: ProviderStatus | null = current ? store.statusOf(current.id) : null
  const currentAccounts: AccountRow[] = current ? store.accountsOf(current.id) : []

  async function guard(label: string, task: () => Promise<unknown>) {
    setNotice('')
    try {
      await task()
      setNotice(`${label}完成`)
    } catch (e) {
      setNotice(`${label}失败：${toErrorMessage(e)}`)
    }
  }

  async function refresh() {
    store.clearModels()
    await store.refresh()
  }

  function selectProvider(id: string) {
    setSelected(id)
    store.clearModels()
    setNotice('')
    setClaimSummary(null)
    store.clearAccountDetail()
    if (id) {
      // 门控自动请求：不对不支持的 provider 发必然失败的请求
      if (supportsCreditBalance(id)) void guard('读取积分', () => store.loadCredits(id))
      if (supportsPermanentLock(id)) void store.loadPermanentLock(id)
    }
  }

  useEffect(() => {
    store.setPluginName(pluginName)
    void refresh()
  }, [pluginName]) // eslint-disable-line react-hooks/exhaustive-deps

  // 登录状态回执（对应旧视图 watch(() => store.login?.status)）
  useEffect(() => {
    const status = store.login?.status
    if (status === 'done') setNotice('授权成功，账号已添加')
    else if (status === 'timeout') setNotice('等待授权超时')
    else if (status === 'cancelled') setNotice('已取消登录')
  }, [store.login?.status])








  return (
    <div ref={scrollRef} className="jet-hub ds-view ds-view--wide scroll-fade flex flex-1 min-h-0 flex-col gap-4 overflow-y-auto scrollbar-thin">
      {/* 页头 */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="nd-eyebrow">plugin / jet hub</p>
          <h1 className="nd-title mt-2">Jet Hub</h1>
          <p className="mt-2 font-mono text-micro text-muted-foreground">
            多账号与渠道管理 · {store.routes?.length ?? 0} 个渠道 · 账号 {store.accountEnabled()}/{store.accountTotal()} 已启用
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={showUsage ? 'default' : 'outline'} onClick={() => setShowUsage((v) => !v)}>Token 用量</Button>
          <Button size="sm" variant={showGateway ? 'default' : 'outline'} onClick={() => setShowGateway((v) => !v)}>本机网关</Button>
          <Button size="sm" variant={showBackup ? 'default' : 'outline'} onClick={() => setShowBackup((v) => !v)}>备份 / 迁移</Button>
          <Button size="sm" disabled={Boolean(store.loading)} onClick={() => void refresh()}>
            {store.loading ? '刷新中…' : '刷新'}
          </Button>
        </div>
      </header>

      {showBackup && <BackupPanel store={store} guard={guard} onNotice={setNotice} />}

      {showUsage && <UsagePanel onError={setNotice} />}

      {showGateway && <GatewayPanel store={store} guard={guard} onNotice={setNotice} />}

      {store.error ? (
        <p className="border-l-2 border-destructive py-2.5 pl-3 text-meta text-destructive">{String(store.error)}</p>
      ) : store.notReady ? (
        <p className="border-l-2 border-[var(--nd-rule-strong)] py-2.5 pl-3 text-meta text-muted-foreground">{String(store.notReady)}</p>
      ) : null}

      {/* 渠道 rail + 面板 */}
      <section className="grid flex-1 grid-cols-[220px_1fr] gap-4 max-md:grid-cols-1">
        <nav aria-label="渠道列表" className="flex min-h-0 flex-col overflow-y-auto scrollbar-thin border-r border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] py-3 pr-3">
          {store.openProviders().length > 0 && (
            <>
              <div className="px-2 py-1 font-mono text-micro text-muted-foreground">已打开 ({store.openProviders().length})</div>
              {store.openProviders().map((item) => (
                <RailRow
                  key={item.id}
                  name={item.name}
                  meta={`${store.statusOf(item.id).models.total} 模型 · ${store.statusOf(item.id).accounts.enabled} 号`}
                  active={current?.id === item.id}
                  onClick={() => selectProvider(item.id)}
                />
              ))}
            </>
          )}
          {store.closedProviders().length > 0 && (
            <>
              <div className="px-2 py-1 font-mono text-micro text-muted-foreground">已关闭 ({store.closedProviders().length})</div>
              {store.closedProviders().map((item) => (
                <RailRow
                  key={item.id}
                  name={item.name}
                  meta={`${store.statusOf(item.id).models.total} 模型`}
                  active={current?.id === item.id}
                  closed
                  onClick={() => selectProvider(item.id)}
                />
              ))}
            </>
          )}
          {!(store.routes?.length) && !store.loading && <p className="px-2 py-4 text-meta text-muted-foreground">暂无可用渠道</p>}
        </nav>

        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto scrollbar-thin border-y border-[var(--nd-rule)] py-4">
          {current && currentStatus ? (
            <ProviderPanel
              store={store}
              current={current}
              currentStatus={currentStatus}
              currentAccounts={currentAccounts}
              guard={guard}
              onNotice={setNotice}
              onClaimSummary={setClaimSummary}
              claimSummary={claimSummary}
            />
          ) : (
            <p className="py-10 text-center text-meta text-muted-foreground">{store.loading ? '正在读取插件状态…' : '未选择渠道'}</p>
          )}
        </div>
      </section>

      {notice && <p className="border-l-2 border-[var(--nd-rule-strong)] py-2.5 pl-3 text-meta text-muted-foreground">{notice}</p>}

      <p className="flex items-center gap-2 font-mono text-micro text-muted-foreground">
        数据来自插件自身的 RPC（<code>provider.status</code> / <code>account.list</code> / <code>model.list</code>），经 Maxma 后端 <code>POST /api/jet-hub</code> 转发。
      </p>
    </div>
  )
}
