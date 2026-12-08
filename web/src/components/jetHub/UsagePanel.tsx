/**
 * components/jetHub/UsagePanel.tsx — Token 用量面板。
 *
 * 从 `views/JetHubView.tsx` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 这一块直接调 `callJetHub` 读账本，不走 store：账本是只读的 90 天聚合，
 * 与 store 里那些会被后台任务改的状态不同源。四个 state 全部只在本面板用，
 * 所以整体下沉——父组件因此少 4 个 state、1 个动作。
 *
 * `onError` 由父组件传入：它写的是全页共用的 `notice`（页脚展示），
 * 面板自己不持有。
 */

import { useEffect, useState } from 'react'

import { callJetHub } from '@/api'
import { toErrorMessage } from '@/utils/error'
import { Stat } from '@/components/jetHub/primitives'
import { fmtNumber } from '@/components/jetHub/format'

export function UsagePanel({ onError }: { onError: (message: string) => void }) {
  const [totals, setTotals] = useState<Record<string, unknown> | null>(null)
  const [channels, setChannels] = useState<Array<Record<string, unknown>>>([])
  const [history, setHistory] = useState<unknown[]>([])
  const [loading, setLoading] = useState(false)

  async function load() {
    setLoading(true)
    try {
      const [ledger, hist] = await Promise.all([
        callJetHub<{ snapshot?: { channels?: Array<Record<string, unknown>>; totals?: Record<string, unknown> } }>('usage.tokenLedger', {}),
        callJetHub<{ history?: unknown[]; totals?: Record<string, unknown> }>('usage.tokenLedgerHistory', {}),
      ])
      setChannels(ledger?.snapshot?.channels ?? [])
      setTotals(ledger?.snapshot?.totals ?? hist?.totals ?? null)
      setHistory(hist?.history ?? [])
    } catch (e) {
      onError(`读取用量失败：${toErrorMessage(e)}`)
    } finally {
      setLoading(false)
    }
  }

  // 首次挂载即读取：面板是「点了才出现」的，父组件在 toggle 时挂载本组件，
  // 所以挂载等价于原来的 `if (next) load()`，父组件不必再传「请读取」信号。
  useEffect(() => {
    void load()
  }, [])

  return (
    <section className="border-t border-[var(--nd-rule)] pt-5">
      <div className="mb-3">
        <h2 className="nd-section-title">Token 用量</h2>
        <span className="font-mono text-micro text-muted-foreground">来自插件账本（90 天日聚合）</span>
      </div>
      {loading ? (
        <p className="text-meta text-muted-foreground">读取中…</p>
      ) : totals ? (
        <>
          <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))] divide-x divide-[var(--nd-rule)] border-y border-[var(--nd-rule)]">
            <Stat value={fmtNumber(totals.requests)} label="请求" />
            <Stat value={fmtNumber(totals.inputTokens)} label="输入 Tokens" />
            <Stat value={fmtNumber(totals.outputTokens)} label="输出 Tokens" />
            <Stat value={fmtNumber(totals.cacheReadTokens)} label="缓存读取" />
            <Stat value={fmtNumber(totals.reasoningTokens)} label="思考 Tokens" />
            <Stat value={fmtNumber(totals.errors)} label="错误" />
          </div>
          {channels.length > 0 ? (
            <ul className="mt-3 flex flex-col gap-1">
              {channels.map((channel, idx) => {
                const t = channel.totals as { requests?: number; inputTokens?: number; outputTokens?: number } | undefined
                return (
                  <li key={idx} className="flex items-center justify-between gap-2 border-b border-[var(--nd-rule)] py-2.5 text-ui">
                    <span className="text-foreground">{String(channel.provider || channel.channel || `渠道 ${idx + 1}`)}</span>
                    <span className="font-mono text-micro text-muted-foreground">
                      {fmtNumber(t?.requests)} 次 · 输入 {fmtNumber(t?.inputTokens)} · 输出 {fmtNumber(t?.outputTokens)}
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="mt-3 text-meta text-muted-foreground">账本里还没有记录。等 Maxma 里用这些渠道跑过对话后，这里会出现按渠道的用量。</p>
          )}
          <p className="mt-2 font-mono text-micro text-muted-foreground">历史采样点：{history.length} 条</p>
        </>
      ) : (
        <p className="text-meta text-muted-foreground">暂无用量数据。</p>
      )}
    </section>
  )
}
