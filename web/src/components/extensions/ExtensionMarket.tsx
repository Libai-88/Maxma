import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, ArrowUpCircle, Check, Download, Package, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { api } from '@/api'

/**
 * 扩展市场（EXT-MARKET-001）。
 *
 * 信任模型是**签名**，不是代码审查：pi 扩展不是沙箱，装上就等于给了对方
 * 本机用户权限。所以市场只分发官方私钥签过的索引里列出的包，用户装到的
 * 包摘要必须与已验签清单逐字节一致。
 *
 * 界面必须把这件事说清楚——`signed` 为 false 时不渲染任何安装按钮，
 * 而不是「先显示再失败」。
 */

interface MarketEntry {
  id: string
  name: string
  version: string
  description: string
  author?: string
  homepage?: string
  size?: number
  tags?: string[]
  /** 该扩展声明的依赖包名（发布时由签名工具写入索引）。 */
  dependencies?: string[]
  installed: boolean
  /** 目录在但没有安装记录（用户手放的）——我们不知道版本，不能说它旧。 */
  unmanaged?: boolean
  installed_version?: string | null
  installed_at?: string | null
  updated_at?: string | null
  update_available?: boolean
  /** 版本没变但包变了（作者只改代码没 bump 版本号）。 */
  digest_changed?: boolean
}

interface MarketPayload {
  enabled: boolean
  signed: boolean
  error: string | null
  extensions: MarketEntry[]
}

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function ExtensionMarket({ onInstalled }: { onInstalled: () => void }) {
  const [data, setData] = useState<MarketPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  /** 最近一次安装/更新的校验盲区（无法静态判定的动态 import）。 */
  const [blindSpots, setBlindSpots] = useState<Array<{ expression: string; kind: string }>>([])

  const load = useCallback(async (refresh = false) => {
    setLoading(true)
    setError('')
    try {
      const payload = await api.request<MarketPayload>(`/extensions/market${refresh ? '?refresh=1' : ''}`)
      setData(payload)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function install(entry: MarketEntry) {
    const ok = await confirmAction({
      message:
        `确认安装扩展「${entry.name}」${entry.version ? ` v${entry.version}` : ''}？\n\n` +
        '扩展以与本 Maxma 相同的系统权限运行，能执行命令、读取会话内容、修改发给模型的提示词。' +
        '市场只保证这个包是官方审核并签名过的版本——它仍然是有权限的代码。' +
        ((entry.dependencies?.length ?? 0) > 0
          ? `\n\n它声明了 ${entry.dependencies!.length} 个依赖（${entry.dependencies!.join('、')}），这些包随扩展一起分发，安装后立即校验是否齐全。`
          : ''),
    })
    if (!ok) return
    setBusyId(entry.id)
    setError('')
    try {
      const result = await api.request<{ unresolvable_imports?: Array<{ expression: string; kind: string }> }>(
        '/extensions/market/install',
        { method: 'POST', body: JSON.stringify({ id: entry.id }) },
      )
      setBlindSpots(result.unresolvable_imports ?? [])
      await load()
      onInstalled()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyId('')
    }
  }

  async function update(entry: MarketEntry) {
    const from = entry.installed_version ?? '旧版'
    const ok = await confirmAction({
      message:
        `把扩展「${entry.name}」从 ${from} 更新到 ${entry.version}？\n\n` +
        (entry.digest_changed
          ? '注意：版本号没变但包内容变了——作者只改了代码，没有 bump 版本。'
          : '更新会替换整个扩展目录，旧文件不保留。'),
    })
    if (!ok) return
    setBusyId(entry.id)
    setError('')
    try {
      const result = await api.request<{ unresolvable_imports?: Array<{ expression: string; kind: string }> }>(
        '/extensions/market/update',
        { method: 'POST', body: JSON.stringify({ id: entry.id }) },
      )
      setBlindSpots(result.unresolvable_imports ?? [])
      await load()
      onInstalled()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyId('')
    }
  }

  async function uninstall(entry: MarketEntry) {
    const ok = await confirmAction({ message: `确认卸载扩展「${entry.name}」？目录会被删除，不可恢复。` })
    if (!ok) return
    setBusyId(entry.id)
    setError('')
    try {
      await api.request(`/extensions/market/${encodeURIComponent(entry.id)}`, { method: 'DELETE' })
      await load()
      onInstalled()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyId('')
    }
  }

  if (loading && !data) {
    return (
      <div role="status" aria-live="polite" className="py-3">
        <span className="sr-only">正在读取扩展市场…</span>
        <div className="grid gap-2" aria-hidden="true">
          {Array.from({ length: 3 }).map((_, n) => (
            <div key={n} className="grid gap-2 border-b border-[var(--nd-rule)] py-3">
              <span className="block h-2.5 w-[46%] bg-muted" />
              <span className="block h-2.5 w-[80%] bg-muted" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  // 市场关闭或索引未验签：说清原因，不给任何安装入口。
  if (data && (!data.enabled || !data.signed)) {
    const marketEnabled = data.enabled
    return (
      <div className="border-y border-[var(--nd-rule)] py-6">
        <div className="flex items-center gap-2 font-mono text-micro text-muted-foreground">
          <Package className="size-3.5" />
          {marketEnabled ? '扩展市场索引不可用' : '扩展市场未启用'}
        </div>
        <p className="mt-1.5 max-w-[64ch] text-meta leading-relaxed text-muted-foreground">
          {data.error ?? (marketEnabled
            ? '索引尚未通过官方签名校验，无法确认扩展来源与完整性。'
            : '市场需要官方签名公钥才能启用。')}
          {' '}没有可信签名就无法确认「装到的包是官方审核过的那个」，
          所以这里不提供任何网络安装入口。你仍然可以用上面的「新建扩展」，或把扩展文件夹放进用户扩展目录。
        </p>
      </div>
    )
  }

  const list = (data?.extensions ?? []).filter((e) => {
    if (!query.trim()) return true
    const q = query.trim().toLowerCase()
    return (
      e.name.toLowerCase().includes(q) ||
      e.id.toLowerCase().includes(q) ||
      e.description.toLowerCase().includes(q) ||
      (e.tags ?? []).some((t) => t.toLowerCase().includes(q))
    )
  })

  return (
    <div className="mb-6 border-y border-[var(--nd-rule)] py-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2 font-mono text-micro text-muted-foreground">
          <Package className="size-3.5" />
          扩展市场
        </div>
        <span className="font-mono text-micro text-muted-foreground">
          {data?.extensions.length ?? 0} 个 · {data?.signed ? '索引已签名' : '索引未验签'}
        </span>
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索扩展…"
          aria-label="搜索扩展市场"
          className="ml-auto w-[200px] max-sm:w-full"
        />
      </div>

      <p className="mb-3 max-w-[72ch] text-meta leading-relaxed text-muted-foreground">
        只分发官方私钥签过名的包；安装前会比对摘要，包体被改过一个字节都会拒绝。
        但请记住：扩展以本机用户权限运行，签名保证「来源可信」，不保证「行为无害」。
      </p>

      {error && (
        <div className="mb-3 border-l-2 border-destructive py-1.5 pl-3 font-mono text-micro text-destructive">
          {error}
        </div>
      )}

      {/*
        校验盲区：安装成功但有些动态 import 无法在安装时判定。
        必须显示——否则用户会以为「没报错 = 依赖都查过了」。
      */}
      {blindSpots.length > 0 && (
        <div className="mb-3 border-l-2 border-[var(--clash)] py-1.5 pl-3">
          <div className="flex items-center gap-2 font-mono text-micro text-[var(--clash)]">
            <AlertTriangle className="size-3.5" />
            安装成功，但有 {blindSpots.length} 处动态 import 无法在安装时校验
          </div>
          <p className="mt-1 max-w-[70ch] text-meta leading-relaxed text-muted-foreground">
            这些位置用运行时变量决定加载什么包，静态扫描看不到。如果扩展运行时报「找不到模块」，原因就在这里。
          </p>
          <div className="mt-1.5 flex flex-col gap-0.5">
            {blindSpots.map((spot) => (
              <code key={spot.expression} className="break-all font-mono text-micro text-foreground">
                {spot.expression}
              </code>
            ))}
          </div>
        </div>
      )}

      {list.length === 0 ? (
        <p className="border-y border-[var(--nd-rule)] py-6 font-mono text-micro text-muted-foreground">
          {query.trim() ? `没有匹配「${query}」的扩展。` : '市场清单为空。'}
        </p>
      ) : (
        <div className="flex flex-col border-t border-[var(--nd-rule)]">
          {list.map((entry) => (
            <div key={entry.id} className="flex items-start justify-between gap-3 border-b border-[var(--nd-rule)] py-2.5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-ui font-medium text-foreground">{entry.name}</span>
                  {entry.version && <span className="font-mono text-micro text-muted-foreground">v{entry.version}</span>}
                  {entry.installed && !entry.update_available && (
                    <span className="inline-flex items-center gap-1 font-mono text-micro text-status-done">
                      <Check className="size-3" />
                      已安装{entry.installed_version ? ` v${entry.installed_version}` : ''}
                    </span>
                  )}
                  {entry.update_available && (
                    <span className="inline-flex items-center gap-1 font-mono text-micro text-[var(--clash)]">
                      <ArrowUpCircle className="size-3" />
                      {entry.digest_changed && !entry.installed_version
                        ? '内容有更新'
                        : `可更新 ${entry.installed_version ?? '?'} → ${entry.version}`}
                    </span>
                  )}
                  {entry.unmanaged && (
                    <span
                      className="inline-flex items-center gap-1 font-mono text-micro text-muted-foreground"
                      title="这个目录不是从市场安装的，Maxma 不知道它的版本，因此不会提示更新"
                    >
                      <AlertTriangle className="size-3" />
                      手动放置
                    </span>
                  )}
                  {formatSize(entry.size) && (
                    <span className="font-mono text-micro text-muted-foreground">{formatSize(entry.size)}</span>
                  )}
                </div>
                <p className="mt-1 max-w-[70ch] text-meta leading-relaxed text-muted-foreground">{entry.description}</p>
                <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-micro text-muted-foreground">
                  <span>{entry.id}</span>
                  {entry.author && <span>· {entry.author}</span>}
                  {(entry.dependencies?.length ?? 0) > 0 && (
                    <span title={entry.dependencies!.join("、")}>
                      · 依赖 {entry.dependencies!.length} 个（随包分发）
                    </span>
                  )}
                  {(entry.tags ?? []).map((tag) => (
                    <span key={tag} className="nd-badge-clash">{tag}</span>
                  ))}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {entry.installed ? (
                  <>
                    {entry.update_available && (
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={busyId === entry.id}
                        onClick={() => void update(entry)}
                      >
                        <ArrowUpCircle className={cn('mr-1 size-3.5', busyId === entry.id && 'animate-pulse')} />
                        {busyId === entry.id ? '更新中…' : '更新'}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={busyId === entry.id}
                      onClick={() => void uninstall(entry)}
                    >
                      <Trash2 className="mr-1 size-3.5" />
                      {busyId === entry.id ? '卸载中…' : '卸载'}
                    </Button>
                  </>
                ) : entry.unmanaged ? (
                  <span
                    className="inline-flex items-center gap-1 font-mono text-micro text-muted-foreground"
                    title="目录已存在但不是市场安装的，市场不能覆盖它；可直接把它当成你自己的扩展。"
                  >
                    <AlertTriangle className="size-3.5" />
                    手动放置
                  </span>
                ) : (
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={busyId === entry.id}
                    onClick={() => void install(entry)}
                  >
                    <Download className={cn('mr-1 size-3.5', busyId === entry.id && 'animate-pulse')} />
                    {busyId === entry.id ? '安装中…' : '安装'}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 flex items-center gap-2">
        <Button variant="ghost" size="xs" disabled={loading} onClick={() => void load(true)}>
          刷新清单
        </Button>
        {data?.error && (
          <span className="inline-flex items-center gap-1 font-mono text-micro text-muted-foreground">
            <AlertTriangle className="size-3" />
            {data.error}
          </span>
        )}
      </div>
    </div>
  )
}
