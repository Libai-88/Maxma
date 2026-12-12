import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Hammer, RefreshCw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { formatDate } from '@/lib/datetime'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { api } from '@/api'
import { ExtensionMarket } from './ExtensionMarket'

/**
 * 扩展面板（EXT-VISIBLE-001 / EXT-TOGGLE-001）。
 *
 * 使命对齐的依据：pi 的扩展是"能力"的一部分，Maxma 作为展示层必须让它们
 * **看得见、控得住**。此前后端把官方 `extensionsResult` 丢掉，界面既看不到
 * 用户自装扩展，也看不到加载失败——沉默比报错更危险，所以这里优先展示错误。
 *
 * 安全文案与后端 `/api/extensions` 返回的 notes 同源，避免两处各写一套。
 */

interface ExtensionInfo {
  id: string
  name: string
  path: string
  scope: 'user' | 'inline' | 'builtin' | 'other'
  enabled: boolean
  disablable: boolean
  hidden: boolean
}

interface ExtensionsPayload {
  agent_dir: string
  extensions_dir: string
  loaded: boolean
  loaded_at: number | null
  probe: boolean
  extensions: ExtensionInfo[]
  errors: Array<{ path: string; error: string }>
  warnings: Array<{ path: string; warning: string }>
  disabled: string[]
  protected_bundled: string[]
  notes: string[]
  /** 仅「新建扩展」返回：这次实际创建了什么。 */
  created?: { id: string; dir: string; tool_name: string; command: string }
}

const SCOPE_LABEL: Record<ExtensionInfo['scope'], string> = {
  user: '用户扩展',
  inline: 'Maxma 内置',
  builtin: 'pi 内置',
  other: '其他来源',
}

export function ExtensionsPanel() {
  const [data, setData] = useState<ExtensionsPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [newName, setNewName] = useState('')
  const [creating, setCreating] = useState(false)
  const [createNote, setCreateNote] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const payload = await api.request<ExtensionsPayload>('/extensions')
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

  /** 显式重新探测：不建会话，只走一次资源加载，把用户扩展的真实错误暴露出来。 */
  async function refresh() {
    setBusyId('__refresh__')
    setError('')
    try {
      const payload = await api.request<ExtensionsPayload>('/extensions/refresh', { method: 'POST' })
      setData(payload)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyId('')
    }
  }

  async function toggleExtension(info: ExtensionInfo) {
    const action = info.enabled ? '禁用' : '启用'
    const ok = await confirmAction({
      message:
        `确认${action}扩展「${info.name}」？\n\n` +
        '扩展以与本会话相同的系统权限运行，请确认来源可信。' +
        `${action}只影响之后新建的会话，当前会话保持创建时的扩展集合。`,
    })
    if (!ok) return
    setBusyId(info.id)
    setError('')
    try {
      const payload = await api.request<ExtensionsPayload>('/extensions', {
        method: 'PUT',
        body: JSON.stringify({ id: info.id, enabled: !info.enabled }),
      })
      setData(payload)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyId('')
    }
  }

  /**
   * 新建扩展：后端用与 CLI 相同的模板生成 index.ts + README，写盘后立即探测。
   * 界面上只做一次轻校验，命名规则以后端为准（避免两套正则漂移）。
   */
  async function createExtension() {
    const name = newName.trim()
    if (!name) {
      setError('先填一个扩展名，例如 hello-tools')
      return
    }
    setCreating(true)
    setError('')
    setCreateNote('')
    try {
      const payload = await api.request<ExtensionsPayload>('/extensions/scaffold', {
        method: 'POST',
        body: JSON.stringify({ name }),
      })
      setData(payload)
      const created = payload.created
      setCreateNote(
        created
          ? `已创建 ${created.id}；工具 ${created.tool_name}，命令 /${created.command}。新建会话后生效。`
          : '已创建扩展。新建会话后生效。',
      )
      setNewName('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setCreating(false)
    }
  }

  if (loading) {
    return (
      <div role="status" aria-live="polite" className="py-3">
        <span className="sr-only">正在读取扩展清单…</span>
        <div className="grid grid-cols-2 border-t border-[var(--nd-rule)] max-md:grid-cols-1" aria-hidden="true">
          {Array.from({ length: 4 }).map((_, n) => (
            <div key={n} className="grid gap-2 border-b border-r border-[var(--nd-rule)] py-3 pl-3">
              <span className="block h-2.5 w-[52%] bg-muted" />
              <span className="block h-2.5 w-[82%] bg-muted" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="border-y border-[var(--nd-rule)] py-10">
        <span className="nd-eyebrow">extensions / unavailable</span>
        <div className="nd-title-sm mt-1 text-destructive">扩展清单暂时不可用</div>
        <p className="mt-1.5 max-w-[60ch] font-mono text-micro text-muted-foreground">{error}</p>
        <Button className="mt-3" variant="outline" onClick={() => void load()}>
          重试
        </Button>
      </div>
    )
  }

  const extensions = data?.extensions ?? []
  const userCount = extensions.filter((e) => e.scope === 'user').length
  const errorCount = data?.errors.length ?? 0

  return (
    <div className="pb-6">
      {/* 加载错误优先展示：沉默比报错更危险 */}
      {errorCount > 0 && (
        <div className="mb-4 border-l-2 border-destructive py-1.5 pl-3">
          <div className="flex items-center gap-2 font-mono text-micro text-destructive">
            <AlertTriangle className="size-3.5" />
            {errorCount} 个扩展加载失败（它们不会参与会话）
          </div>
          <div className="mt-1.5 flex flex-col border-t border-[var(--nd-rule)]">
            {data!.errors.map((e) => (
              <div key={e.path} className="border-b border-[var(--nd-rule)] py-1.5">
                <div className="break-all font-mono text-micro text-muted-foreground">{e.path}</div>
                <div className="mt-0.5 break-words text-meta text-foreground">{e.error}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {error && data && (
        <div className="mb-4 border-l-2 border-destructive py-1.5 pl-3 font-mono text-micro text-destructive">
          {error}
        </div>
      )}

      {data && !data.loaded && (
        <div className="mb-4 border-y border-[var(--nd-rule)] py-2 text-meta text-muted-foreground">
          还没有加载记录：本进程尚未创建过会话。新建一个对话，或点下方「重新探测」，
          这里会显示 pi 真实加载到的扩展。
        </div>
      )}

      {data && data.loaded && data.probe && (
        <div className="mb-4 font-mono text-micro text-muted-foreground">
          以下为「重新探测」结果（只装配拒止锚 + 用户扩展，不含审批/遥测/MCP）；
          时间 {data.loaded_at ? formatDate(data.loaded_at) : '未知'}
        </div>
      )}

      <div className="mb-2 flex flex-wrap items-baseline gap-3 border-b border-[var(--nd-rule-strong)] pb-2">
        <SectionTitle>扩展 ({extensions.length})</SectionTitle>
        <span className="font-mono text-micro text-muted-foreground">
          用户扩展 {userCount} · 可禁用 {extensions.filter((e) => e.disablable).length}
        </span>
        <Button variant="ghost" size="xs" disabled={busyId === '__refresh__'} onClick={() => void refresh()}>
          <RefreshCw className={cn('mr-1 size-3.5', busyId === '__refresh__' && 'animate-spin')} />
          {busyId === '__refresh__' ? '探测中…' : '重新探测'}
        </Button>
      </div>

      {/*
        扩展目录**始终显示**，不只在空状态。用户装了第三方扩展、或想再装一个时，
        同样需要知道「放哪儿」——而这条路径在便携包里是 data\pi\extensions，
        与 pi CLI 的 ~/.pi/agent/extensions 不同（Maxma 把 agentDir 重定向进包内，
        会话/凭据/扩展都随包走）。只写在空状态里，等于「有扩展的人永远看不到」。
      */}
      <div className="mb-4">
        <div className="font-mono text-micro text-muted-foreground">用户扩展目录（把扩展文件夹放进来）</div>
        <code className="mt-1 block break-all font-mono text-micro text-foreground">
          {data?.extensions_dir ?? '~/.pi/agent/extensions'}
        </code>
      </div>

      {/* 扩展市场：只分发官方签名过的包（未配置公钥时整体关闭） */}
      <ExtensionMarket onInstalled={() => void load()} />

      {/* 新建扩展：让"从零写一个"变成"点一下就有能跑的骨架" */}
      <div className="mb-4 border-y border-[var(--nd-rule)] py-3">
        <div className="mb-1 flex items-center gap-2 font-mono text-micro text-muted-foreground">
          <Hammer className="size-3.5" />
          新建扩展
        </div>
        <p className="mb-2 max-w-[70ch] text-meta leading-relaxed text-muted-foreground">
          生成可直接运行的 <code className="font-mono text-foreground">index.ts</code>（一个示例工具 +
          一个斜杠命令）与 README，创建后立即探测；加载失败会出现在上方错误区。
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !creating) void createExtension()
            }}
            placeholder="hello-tools"
            aria-label="新扩展名"
            className="max-w-60"
            disabled={creating}
          />
          <Button disabled={creating} onClick={() => void createExtension()}>
            {creating ? '创建中…' : '创建'}
          </Button>
          <span className="font-mono text-micro text-muted-foreground">
            小写字母开头，a-z / 0-9 / 连字符，2–32 字符
          </span>
        </div>
        {createNote && <div className="mt-2 break-all font-mono text-micro text-status-done">{createNote}</div>}
      </div>

      {extensions.length === 0 ? (
        <div className="border-y border-[var(--nd-rule)] py-8">
          <span className="nd-eyebrow">extensions / 00</span>
          <div className="nd-title-sm mt-1">未发现任何扩展</div>
          <p className="mt-1.5 max-w-[64ch] text-meta text-muted-foreground">
            用上面的「新建扩展」生成一个能跑的骨架；也可以把已有扩展放进上面的用户扩展目录，pi 会在下次会话创建时加载。
          </p>
        </div>
      ) : (
        <div className="flex flex-col border-t border-[var(--nd-rule)]">
          {extensions.map((ext) => (
            <div
              key={ext.id}
              className="flex items-start justify-between gap-3 border-b border-[var(--nd-rule)] py-2.5"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-ui font-medium text-foreground">{ext.name}</span>
                  <span className="font-mono text-micro text-muted-foreground">{SCOPE_LABEL[ext.scope]}</span>
                  <span className={cn('inline-flex items-center gap-1 font-mono text-micro', ext.enabled ? 'text-foreground' : 'text-muted-foreground')}>
                    <span className={cn('size-1', ext.enabled ? 'bg-primary' : 'bg-muted-foreground')} />
                    {ext.enabled ? '已启用' : '已禁用'}
                  </span>
                </div>
                <div className="mt-1 break-all font-mono text-micro text-muted-foreground">{ext.path}</div>
              </div>
              {ext.disablable ? (
                <Button
                  variant="ghost"
                  size="xs"
                  className="shrink-0"
                  disabled={busyId === ext.id}
                  onClick={() => void toggleExtension(ext)}
                >
                  {busyId === ext.id ? '处理中…' : ext.enabled ? '禁用' : '启用'}
                </Button>
              ) : (
                <span className="shrink-0 font-mono text-micro text-muted-foreground">不可禁用</span>
              )}
            </div>
          ))}
        </div>
      )}

      {(data?.warnings.length ?? 0) > 0 && (
        <div className="mt-4 border-t border-[var(--nd-rule)] pt-3">
          <div className="nd-section-title">警告</div>
          {data!.warnings.map((w) => (
            <div key={w.path} className="mt-1.5 border-b border-[var(--nd-rule)] pb-2 pt-2">
              <div className="break-all font-mono text-micro text-muted-foreground">{w.path}</div>
              <div className="text-meta text-foreground">{w.warning}</div>
            </div>
          ))}
        </div>
      )}

      {/* 安全边界说明（与后端 notes 同源） */}
      <div className="mt-4 border-t border-[var(--nd-rule)] pt-3 font-mono text-micro leading-5 text-muted-foreground">
        {(data?.notes ?? []).map((note) => (
          <div key={note} className="mb-0.5">
            · {note}
          </div>
        ))}
        <div className="mt-1 break-all">扩展目录：{data?.extensions_dir ?? '~/.pi/agent/extensions'}</div>
      </div>
    </div>
  )
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="nd-section-title">{children}</h3>
}
