import { useCallback, useEffect, useState } from 'react'
import { api } from '@/api'
import { useSessionStore } from '@/stores/session'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { safeCopyText } from '@/lib/clipboard'
import { showToast } from '@/lib/toast'
import { formatDate } from '@/lib/datetime'
import type { SessionShare, SessionSnapshot } from '@/types/collab'
import { Trash2, Plus, Copy, RotateCcw, Lock } from 'lucide-react'

function shareModeLabel(mode: string): string {
  if (mode === 'read') return '只读'
  if (mode === 'write') return '可写'
  return mode
}

/** 协作：会话分享链接与快照管理。 */
export default function CollabView() {
  const sessionId = useSessionStore((s) => s.sessionId)
  const [shares, setShares] = useState<SessionShare[]>([])
  const [snapshots, setSnapshots] = useState<SessionSnapshot[]>([])
  const [loading, setLoading] = useState(true)
  /** 读取失败原因：此前 catch 成空数组，页面显示「还没有分享/快照」，把故障说成「你没有」。 */
  const [loadError, setLoadError] = useState('')
  const [creating, setCreating] = useState(false)
  const [snapshotting, setSnapshotting] = useState(false)
  const [restoring, setRestoring] = useState('')
  /** 新建分享的可选约束：不填就是「任何人拿到链接都能看」。 */
  const [password, setPassword] = useState('')
  const [maxAccess, setMaxAccess] = useState('')

  const load = useCallback(async () => {
    if (!sessionId) return
    setLoading(true)
    setLoadError('')
    try {
      // 两个请求互不连坐：一个失败仍展示另一个，但失败的那半必须说出来。
      const [shareRes, snapRes] = await Promise.allSettled([
        api.listSessionShares(sessionId),
        api.listSessionSnapshots(sessionId),
      ])
      const failures: string[] = []
      if (shareRes.status === 'fulfilled') {
        const rows = Array.isArray(shareRes.value) ? shareRes.value : []
        setShares(rows.filter((s) => !s.revoked))
      } else {
        failures.push(`分享链接：${shareRes.reason instanceof Error ? shareRes.reason.message : String(shareRes.reason)}`)
      }
      if (snapRes.status === 'fulfilled') {
        const rows = Array.isArray(snapRes.value) ? snapRes.value : []
        setSnapshots(rows)
      } else {
        failures.push(`快照：${snapRes.reason instanceof Error ? snapRes.reason.message : String(snapRes.reason)}`)
      }
      if (failures.length > 0) setLoadError(failures.join('；'))
    } finally { setLoading(false) }
  }, [sessionId])

  useEffect(() => { void load() }, [load])

  const createShare = async () => {
    if (!sessionId) return
    setCreating(true)
    try {
      const created = await api.createSessionShare({
        session_id: sessionId,
        access_mode: 'read',
        ...(password ? { password } : {}),
        ...(maxAccess && Number(maxAccess) > 0 ? { max_access: Number(maxAccess) } : {}),
      })
      setPassword('')
      setMaxAccess('')
      // 建完直接把可用的链接给用户——之前界面根本不展示链接，只有一串 id。
      const url = (created as { share_url?: string }).share_url
      if (url) {
        await safeCopyText(`${window.location.origin}${url}`)
        showToast('已创建分享链接并复制')
      } else {
        showToast('已创建分享链接')
      }
      await load()
    } catch (e) {
      showToast('创建失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setCreating(false) }
  }

  const revokeShare = async (id: string) => {
    if (!await confirmAction({ message: '确定撤销该分享链接？撤销后链接立即失效。', danger: true, confirmText: '撤销' })) return
    try {
      await api.revokeSessionShare(id)
      await load()
    } catch (e) {
      showToast('撤销失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  const createSnapshot = async () => {
    if (!sessionId) return
    setSnapshotting(true)
    try {
      await api.createSessionSnapshot(sessionId, '')
      showToast('已创建快照')
      await load()
    } catch (e) {
      showToast('快照失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setSnapshotting(false) }
  }

  const restoreSnapshot = async (id: string) => {
    if (!await confirmAction({
      message: '恢复到该快照？之后的对话会转到新分支，原内容仍然保留，可以再切回。',
      confirmText: '恢复',
    })) return
    setRestoring(id)
    try {
      await api.request(`/snapshots/${id}/restore`, { method: 'POST' })
      showToast('已恢复到该快照')
      await load()
    } catch (e) {
      showToast('恢复失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setRestoring('') }
  }

  const deleteSnapshot = async (id: string) => {
    if (!await confirmAction({ message: '确定删除该快照？', danger: true, confirmText: '删除' })) return
    try {
      await api.deleteSessionSnapshot(id)
      await load()
    } catch (e) {
      showToast('删除失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  if (!sessionId) {
    return <div className="flex h-full items-center justify-center text-ui text-muted-foreground">先选一段想分享的对话</div>
  }

  return (
    <div className="app-scroll mx-auto w-full max-w-2xl px-6 py-6">
      <header className="mb-5 border-b border-[var(--nd-rule-strong)] pb-4">
        <span className="nd-eyebrow">协作</span>
        <h2 className="nd-title">协作</h2>
        <p className="nd-prose mt-1 max-w-[64ch]">管理会话分享、快照与协作访问。</p>
      </header>

      {loadError && (
        <div className="mb-4 flex items-start justify-between gap-3 border-l-2 border-destructive py-1.5 pl-3" role="alert">
          <div className="min-w-0">
            <p className="font-mono text-micro text-destructive">读取协作信息失败</p>
            <p className="mt-1 break-words text-caption text-muted-foreground">{loadError}</p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => void load()}>重试</Button>
        </div>
      )}

      {loading ? (
        <div className="py-16" role="status" aria-label="正在读取协作信息"><Spinner /></div>
      ) : (
        <>
          <section>
            <div className="mb-2 flex items-baseline justify-between border-b border-[var(--nd-rule-strong)] pb-2">
              <h3 className="nd-section-title">分享链接</h3>
              <Button variant="ghost" size="xs" disabled={creating} onClick={() => void createShare()}>{creating ? <Spinner className="size-3" /> : <Plus />} 创建分享</Button>
            </div>
            {/* 约束是「创建时」生效的：已发出的链接不能事后改密码，否则
                拿着旧链接的人会突然被锁在外面，且无法得知原因。 */}
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--nd-rule)] py-2.5">
              <Input
                className="h-7 w-40"
                type="password"
                value={password}
                placeholder="密码（可选）"
                aria-label="分享密码"
                onChange={(e) => setPassword(e.target.value)}
              />
              <Input
                className="h-7 w-28"
                type="number"
                min={1}
                value={maxAccess}
                placeholder="次数上限"
                aria-label="访问次数上限"
                onChange={(e) => setMaxAccess(e.target.value)}
              />
              <span className="text-caption text-muted-foreground">留空则任何人凭链接可读</span>
            </div>
            <div className="flex flex-col border-t border-[var(--nd-rule)]">
              {shares.length === 0 && (
                <p className="border-b border-[var(--nd-rule)] py-6 text-caption text-muted-foreground">想把这段话发给别人看？点右上角「创建分享」，拿一个链接。</p>
              )}
              {shares.map((share) => (
                <div key={share.share_id} className="flex items-center gap-3 border-b border-[var(--nd-rule)] py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-micro">{share.share_id}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-micro text-muted-foreground">
                      <span>{formatDate(share.created_at, share.created_at)}</span>
                      {share.expires_at && <span className="text-status-warn">过期于 {formatDate(share.expires_at, share.expires_at)}</span>}
                      {share.password_protected && (
                        <span className="inline-flex items-center gap-0.5"><Lock className="size-2.5" />密码</span>
                      )}
                      {typeof share.max_access === 'number' && (
                        <span>{share.access_count ?? 0}/{share.max_access} 次</span>
                      )}
                    </p>
                  </div>
                  <span className="font-mono text-micro text-muted-foreground">{shareModeLabel(share.access_mode)}</span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="复制分享链接"
                    onClick={() => { void safeCopyText(`${window.location.origin}/share/${share.share_id}`).then((ok) => showToast(ok ? '链接已复制' : '复制失败', ok ? undefined : 'error')) }}
                  >
                    <Copy />
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label="撤销分享" onClick={() => void revokeShare(share.share_id)}><Trash2 /></Button>
                </div>
              ))}
            </div>
          </section>

          <section className="mt-5">
            <div className="mb-2 flex items-baseline justify-between border-b border-[var(--nd-rule-strong)] pb-2">
              <h3 className="nd-section-title">快照</h3>
              <Button variant="ghost" size="xs" disabled={snapshotting} onClick={() => void createSnapshot()}>{snapshotting ? <Spinner className="size-3" /> : <Plus />} 创建快照</Button>
            </div>
            <div className="flex flex-col border-t border-[var(--nd-rule)]">
              {snapshots.length === 0 && (
                <p className="border-b border-[var(--nd-rule)] py-6 text-caption text-muted-foreground">还没有快照。快照记下这一刻对话在树上的位置，之后可以恢复回来。</p>
              )}
              {snapshots.map((snap) => (
                <div key={snap.snapshot_id} className="flex items-center gap-3 border-b border-[var(--nd-rule)] py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-micro">{snap.snapshot_id}</p>
                    <p className="mt-0.5 font-mono text-micro text-muted-foreground">
                      {formatDate(snap.created_at, snap.created_at)}
                      {typeof snap.turn_count === 'number' ? ` · ${snap.turn_count} 条消息` : ''}
                      {snap.restorable === false ? ' · 无可恢复位置' : ''}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="恢复到该快照"
                    disabled={snap.restorable === false || restoring === snap.snapshot_id}
                    onClick={() => void restoreSnapshot(snap.snapshot_id)}
                  >
                    {restoring === snap.snapshot_id ? <Spinner className="size-3" /> : <RotateCcw />}
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label="删除快照" onClick={() => void deleteSnapshot(snap.snapshot_id)}><Trash2 /></Button>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
