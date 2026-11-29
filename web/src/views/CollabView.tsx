import { useEffect, useState } from 'react'
import { api } from '@/api'
import { useSessionStore } from '@/stores/session'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { showToast } from '@/lib/toast'
import { Trash2, Plus } from 'lucide-react'

interface SessionShare {
  id: string
  access_mode: string
  created_at: string
  expires_at?: string
  revoked?: boolean
}
interface SessionSnapshot {
  id: string
  created_at: string
  message_count?: number
}

function formatDate(s: string): string {
  try { return new Date(s).toLocaleString('zh-CN') } catch { return s }
}

/** 协作：会话分享链接与快照管理。 */
export default function CollabView() {
  const sessionId = useSessionStore((s) => s.sessionId)
  const [shares, setShares] = useState<SessionShare[]>([])
  const [snapshots, setSnapshots] = useState<SessionSnapshot[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [snapshotting, setSnapshotting] = useState(false)

  const load = async () => {
    if (!sessionId) return
    setLoading(true)
    try {
      const [shareRes, snapRes] = await Promise.all([
        api.listSessionShares(sessionId).catch(() => ({ shares: [] })),
        api.listSessionSnapshots(sessionId).catch(() => ({ snapshots: [] })),
      ])
      setShares(((shareRes as { shares?: SessionShare[] }).shares ?? []).filter((s) => !s.revoked))
      setSnapshots((snapRes as { snapshots?: SessionSnapshot[] }).snapshots ?? [])
    } finally { setLoading(false) }
  }

  useEffect(() => { void load() }, [sessionId]) // eslint-disable-line react-hooks/exhaustive-deps

  const createShare = async () => {
    if (!sessionId) return
    setCreating(true)
    try {
      await api.createSessionShare({ session_id: sessionId, access_mode: 'read' })
      showToast('已创建分享链接')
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
    return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">请选择一个会话</div>
  }

  return (
    <div className="app-scroll mx-auto w-full max-w-2xl px-6 py-6">
      <header className="mb-5 border-b border-[var(--nd-rule-strong)] pb-4">
        <span className="nd-eyebrow">collab / session</span>
        <h2 className="nd-title">协作</h2>
        <p className="nd-prose mt-1 max-w-[64ch]">管理会话分享、快照与协作访问。</p>
      </header>

      {loading ? (
        <div className="py-16"><Spinner /></div>
      ) : (
        <>
          <section>
            <div className="mb-2 flex items-baseline justify-between border-b border-[var(--nd-rule-strong)] pb-2">
              <h3 className="nd-section-title">分享链接</h3>
              <Button variant="ghost" size="xs" disabled={creating} onClick={() => void createShare()}>{creating ? <Spinner className="size-3" /> : <Plus />} 创建分享</Button>
            </div>
            <div className="flex flex-col border-t border-[var(--nd-rule)]">
              {shares.length === 0 && (
                <p className="border-b border-[var(--nd-rule)] py-6 text-caption text-muted-foreground">还没有分享链接。点右上角「创建分享」，把这段对话发给别人看。</p>
              )}
              {shares.map((share) => (
                <div key={share.id} className="flex items-center gap-3 border-b border-[var(--nd-rule)] py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-micro">{share.id}</p>
                    <p className="mt-0.5 font-mono text-micro text-muted-foreground">
                      创建于 {formatDate(share.created_at)}
                      {share.expires_at ? ` · 过期于 ${formatDate(share.expires_at)}` : ''}
                    </p>
                  </div>
                  <span className="font-mono text-micro text-muted-foreground">{share.access_mode}</span>
                  <Button variant="ghost" size="icon-sm" aria-label="撤销分享" onClick={() => void revokeShare(share.id)}><Trash2 /></Button>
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
                <p className="border-b border-[var(--nd-rule)] py-6 text-caption text-muted-foreground">还没有快照。快照是这一刻对话的完整留档，改动前先存一份。</p>
              )}
              {snapshots.map((snap) => (
                <div key={snap.id} className="flex items-center gap-3 border-b border-[var(--nd-rule)] py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-micro">{snap.id}</p>
                    <p className="mt-0.5 font-mono text-micro text-muted-foreground">
                      创建于 {formatDate(snap.created_at)}{typeof snap.message_count === 'number' ? ` · ${snap.message_count} 条消息` : ''}
                    </p>
                  </div>
                  <Input
                    className="hidden"
                    value={`/share/${snap.id}`}
                    readOnly
                    aria-label="快照链接"
                  />
                  <Button variant="ghost" size="icon-sm" aria-label="删除快照" onClick={() => void deleteSnapshot(snap.id)}><Trash2 /></Button>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
