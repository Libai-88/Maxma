import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '@/api'
import { Spinner } from '@/components/ui/spinner'
import { Tag } from '@/components/ui/tag'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Markdown } from '@/components/common/Markdown'
import { InlineStickers } from '@/components/common/InlineStickers'

interface ShareData {
  share: { access_mode: string; created_at: string; expires_at?: string }
  session_id: string
  messages: { role: string; content: string }[]
  live?: boolean
  live_reason?: string
}

/** 后端在密码缺失/错误时回 401 + `password_required`，用来区分「要密码」和「真出错」。 */
interface ApiError extends Error {
  status?: number
  body?: { detail?: string; password_required?: boolean }
}

function shareModeLabel(mode: string): string {
  return mode === 'read' ? '只读' : mode
}

function formatDate(dateStr: string): string {
  try { return new Date(dateStr).toLocaleString('zh-CN') } catch { return dateStr }
}

/** 分享的会话（只读视图，可带密码）。 */
export default function ShareView() {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [data, setData] = useState<ShareData | null>(null)
  /** 后端要求密码时为 true：这时不算错误，只是还没解锁。 */
  const [needPassword, setNeedPassword] = useState(false)
  const [password, setPassword] = useState('')
  const [unlocking, setUnlocking] = useState(false)
  const shareId = window.location.pathname.split('/').pop() ?? ''

  const load = useCallback(async (pwd?: string) => {
    setError('')
    try {
      setData(pwd
        ? await api.request<ShareData>(`/shares/${shareId}/unlock`, {
          method: 'POST',
          body: JSON.stringify({ password: pwd }),
        })
        : await api.request<ShareData>(`/shares/${shareId}`))
      setNeedPassword(false)
    } catch (e) {
      const err = e as ApiError
      if (err.status === 401 && err.body?.password_required) {
        // 密码错与没填密码是同一件事：停在解锁界面，不弹错误页。
        setNeedPassword(true)
        if (pwd) setError('密码不正确')
      } else {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      setLoading(false)
    }
  }, [shareId])

  useEffect(() => { void load() }, [load])

  const unlock = async () => {
    if (!password) return
    setUnlocking(true)
    try { await load(password) } finally { setUnlocking(false) }
  }

  if (loading) return <div className="flex h-full items-center justify-center" role="status" aria-label="正在加载分享内容"><Spinner /></div>

  if (needPassword) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <h2 className="text-subtitle font-semibold">这个分享需要密码</h2>
        <p className="max-w-[42ch] text-body text-muted-foreground">
          向分享者索取访问密码。密码只用于本次打开，不会被保存。
        </p>
        <div className="flex w-full max-w-xs gap-2">
          <Input
            type="password"
            value={password}
            aria-label="分享密码"
            placeholder="输入密码"
            autoFocus
            onChange={(e) => { setPassword(e.target.value); if (error) setError('') }}
            onKeyDown={(e) => { if (e.key === 'Enter') void unlock() }}
          />
          <Button onClick={() => void unlock()} disabled={!password || unlocking}>
            {unlocking ? <Spinner className="size-3" /> : '打开'}
          </Button>
        </div>
        {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
        <Link to="/" className="rounded-sm text-ui underline text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/55">← 返回首页</Link>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <h2 className="text-subtitle font-semibold text-destructive">无法访问分享</h2>
        <p role="alert" className="text-body text-muted-foreground">{error}</p>
        <Link to="/" className="rounded-sm text-ui underline focus-visible:ring-2 focus-visible:ring-ring/55">← 返回首页</Link>
      </div>
    )
  }

  if (!data) return null

  return (
    <div className="app-scroll mx-auto w-full max-w-3xl px-6 py-8">
      <header className="mb-5 flex items-center justify-between">
        <h2 className="text-subtitle font-semibold">分享的会话</h2>
        <Link to="/" className="rounded-sm text-ui text-muted-foreground underline hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/55">← 返回</Link>
      </header>
      <div className="mb-5 flex flex-wrap items-center gap-3 text-caption text-muted-foreground">
        <Tag>{shareModeLabel(data.share.access_mode)}</Tag>
        <span>创建于 {formatDate(data.share.created_at)}</span>
        {data.share.expires_at && <span className="text-status-warn">过期于 {formatDate(data.share.expires_at)}</span>}
      </div>
      <div className="flex flex-col gap-3">
        {data.live === false ? (
          <p className="py-16 text-center text-body text-muted-foreground">
            {data.live_reason || '会话暂不可读取'}
          </p>
        ) : (
          <>
            {data.messages.length === 0 && (
              <p className="py-16 text-center text-body text-muted-foreground">这段对话还没开始。</p>
            )}
            {data.messages.map((msg, idx) => (
              <div key={idx} className="border-b border-[var(--nd-rule)] py-4">
                <p className="mb-2 font-mono text-micro text-muted-foreground">{msg.role === 'user' ? '你' : 'Maxma'}</p>
                {msg.role === 'user'
                  ? <InlineStickers text={msg.content} className="whitespace-pre-wrap text-body leading-relaxed" />
                  : <Markdown content={msg.content} className="text-body leading-relaxed" />}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  )
}
