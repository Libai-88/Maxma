import { useEffect, useState } from 'react'
import { Check, Copy, Download, FileCheck2, Fingerprint, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { verifyPassport } from '@/lib/passport'
import type { CoworkTaskPassportBundle } from '@/types/cowork'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function routeText(bundle: CoworkTaskPassportBundle | null): string {
  const route = bundle?.passport.route
  if (!route) return '待运行'
  const location = route.location === 'local' ? '本机' : route.location === 'cloud' ? '云端' : route.location || '未知'
  return `${location} · ${route.provider_label || route.provider_id || '模型'}`
}

function downloadText(content: string, filename: string, type: string): void {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function PassportRow({ label, value, detail, wrap = false }: { label: string; value: string; detail?: string; wrap?: boolean }) {
  return (
    <div className="grid grid-cols-[92px_minmax(0,1fr)] gap-4 border-b border-[var(--nd-rule)] py-2.5 last:border-b-0">
      <dt className="nd-eyebrow">{label}</dt>
      <dd className="min-w-0">
        <span className={`block font-mono text-micro text-foreground ${wrap ? 'break-words' : 'truncate'}`} title={value}>{value}</span>
        {detail && <span className="mt-0.5 block break-words font-mono text-micro text-muted-foreground" title={detail}>{detail}</span>}
      </dd>
    </div>
  )
}

export function TaskPassportCard({
  taskId,
  status,
  artifactCount,
  updatedAt,
}: {
  taskId: string
  status: string
  artifactCount: number
  updatedAt: string
}) {
  const [bundle, setBundle] = useState<CoworkTaskPassportBundle | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const [noteOk, setNoteOk] = useState(false)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    setBundle(null)
    api.getCoworkTaskPassport(taskId)
      .then((next) => {
        if (cancelled) return
        setBundle(next)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [artifactCount, status, taskId, updatedAt])

  function retry(): void {
    setLoading(true)
    setError('')
    api.getCoworkTaskPassport(taskId)
      .then((next) => {
        setBundle(next)
        setError('')
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => setLoading(false))
  }

  async function copyDigest(): Promise<void> {
    if (!bundle) return
    try {
      await navigator.clipboard.writeText(bundle.passport.integrity.digest)
      setNoteOk(true)
      setNote('护照指纹已复制')
    } catch {
      setNoteOk(false)
      setNote('复制失败，请打开详情手动选择指纹')
    }
  }

  if (loading) {
    return (
      <section className="flex items-center gap-3 border-y border-[var(--nd-rule)] py-3 font-mono text-micro text-muted-foreground" aria-label="Maxma 任务护照">
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        正在生成任务护照
      </section>
    )
  }

  if (error || !bundle) {
    return (
      <section className="border-y border-[var(--nd-rule)] py-3" aria-label="Maxma 任务护照">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-mono text-micro text-muted-foreground">
            <Fingerprint className="size-3.5" aria-hidden />
            任务护照暂不可用
          </div>
          <Button size="sm" variant="outline" onClick={retry}>
            <RefreshCw className="size-3.5" aria-hidden />
            重试
          </Button>
        </div>
        {error && <p className="mt-2 break-words font-mono text-micro text-destructive">{error}</p>}
      </section>
    )
  }

  const { passport, markdown, filenames } = bundle
  const localOnly = passport.task.data_policy === 'local_only'
  const route = routeText(bundle)
  const approvalText = `${passport.approvals.approved}/${passport.approvals.total}`
  const digestShort = passport.integrity.digest.slice(0, 12)

  async function verify(): Promise<void> {
    setChecking(true)
    setNote('')
    try {
      const result = await verifyPassport(passport)
      if (result.matches && result.passportIdMatches) {
        setNoteOk(true)
        setNote('本地核验通过：指纹与护照正文一致，编号匹配')
      } else {
        setNoteOk(false)
        setNote('核验未通过：护照正文或指纹已被改动')
      }
    } catch {
      setNoteOk(false)
      setNote('本地核验失败：浏览器加密能力不可用')
    } finally {
      setChecking(false)
    }
  }

  return (
    <>
      {/* 窄窗口只保留一行凭证摘要，完整凭证在弹窗中查看。 */}
      <button
        type="button"
        className="group flex w-full items-center gap-2.5 border-y border-[var(--nd-rule-strong)] px-0 py-3 text-left transition-colors duration-fast ease-standard hover:bg-foreground/[0.04] xl:hidden"
        aria-label="打开 Maxma 任务护照"
        onClick={() => setOpen(true)}
      >
        <span className="shrink-0 font-heading text-ui font-medium text-foreground">交付凭证</span>
        <span className="min-w-0 truncate font-mono text-micro text-muted-foreground">NO. {digestShort}</span>
        <span className={localOnly
          ? 'shrink-0 font-mono text-micro text-success'
          : 'shrink-0 font-mono text-micro text-muted-foreground'}
        >
          <ShieldCheck className="mr-1 inline size-3" aria-hidden />
          {localOnly ? '仅本地' : '允许云端'}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1 font-mono text-micro text-primary group-hover:text-foreground">
          查看
          <FileCheck2 className="size-3.5" aria-hidden />
        </span>
      </button>

      <section className="hidden border-y border-[var(--nd-rule-strong)] py-4 xl:block" aria-label="Maxma 任务护照">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <div className="grid size-11 shrink-0 -rotate-2 place-items-center border border-success/60 font-heading text-base font-semibold text-success" aria-hidden>
              M
            </div>
            <div className="min-w-0">
              <p className="nd-eyebrow">Maxma / passport</p>
              <h2 className="nd-title-sm mt-1">交付凭证</h2>
              <p className="mt-1 font-mono text-micro text-muted-foreground">NO. {digestShort} · 签发于 {new Date(passport.issued_at).toLocaleString('zh-CN')}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
              <FileCheck2 className="size-3.5" aria-hidden />
              查看凭证
            </Button>
            <Button size="sm" variant="ghost" onClick={() => downloadText(JSON.stringify(passport, null, 2), filenames.json, 'application/json')}>
              <Download className="size-3.5" aria-hidden />
              JSON
            </Button>
          </div>
        </div>
        <dl className="mt-4 border-t border-[var(--nd-rule-strong)] pt-2.5">
          <PassportRow label="模型路由" value={route} detail={passport.route?.reason || undefined} wrap />
          <PassportRow label="审批" value={approvalText} detail={`${passport.approvals.pending} 待处理`} />
          <PassportRow label="交付物" value={`${passport.artifacts.count} 件`} detail={formatBytes(passport.artifacts.total_bytes)} />
          <PassportRow label="数据边界" value={passport.task.data_policy} detail={localOnly ? '仅本机文件与工具，无云端请求' : '允许按既有策略调用云端模型'} />
          <PassportRow label="指纹" value={digestShort} detail={passport.integrity.digest} />
        </dl>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--nd-rule)] pt-2.5">
          <span className="inline-flex items-center gap-1.5 font-mono text-micro text-success">
            <ShieldCheck className="size-3" aria-hidden />
            本地核验 · SHA-256
          </span>
          <span className="font-mono text-micro text-muted-foreground">签发后内容与指纹一同存档</span>
        </div>
      </section>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Fingerprint className="size-4 text-success" aria-hidden />
              交付凭证
            </DialogTitle>
            <DialogDescription className="font-mono text-micro">
              NO. {digestShort} · 签发于 {new Date(passport.issued_at).toLocaleString('zh-CN')}
            </DialogDescription>
          </DialogHeader>
          <dl className="border-y border-[var(--nd-rule-strong)]">
            <PassportRow label="模型路由" value={route} detail={passport.route?.reason || undefined} wrap />
            <PassportRow label="审批" value={approvalText} detail={`${passport.approvals.pending} 待处理`} />
            <PassportRow label="交付物" value={`${passport.artifacts.count} 件 · ${formatBytes(passport.artifacts.total_bytes)}`} />
            <PassportRow label="数据边界" value={passport.task.data_policy} detail={localOnly ? '仅本机文件与工具，无云端请求' : '允许按既有策略调用云端模型'} />
            <PassportRow label="指纹" value={digestShort} detail={passport.integrity.digest} />
            <PassportRow label="签发时间" value={new Date(passport.issued_at).toLocaleString('zh-CN')} />
          </dl>
          <div className="max-h-[30vh] overflow-auto border-y border-[var(--nd-rule)] bg-[var(--nd-paper)] px-3 py-2.5">
            <pre className="whitespace-pre-wrap break-words font-mono text-micro leading-relaxed text-foreground">{markdown}</pre>
          </div>
          {note && <p role="status" aria-live="polite" className={`flex items-center gap-1.5 text-caption ${noteOk ? 'text-success' : 'text-destructive'}`}>{noteOk && <Check className="size-3.5" aria-hidden />}{note}</p>}
          <DialogFooter className="flex-wrap gap-2 sm:justify-between">
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" onClick={() => void copyDigest()}>
                <Copy className="size-3.5" aria-hidden />
                复制指纹
              </Button>
              <Button variant="ghost" onClick={() => void verify()} disabled={checking}>
                {checking ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <ShieldCheck className="size-3.5" aria-hidden />}
                {checking ? '核验中' : '核验指纹'}
              </Button>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => downloadText(markdown, filenames.markdown, 'text/markdown')}>
                <Download className="size-3.5" aria-hidden />
                Markdown
              </Button>
              <Button onClick={() => downloadText(JSON.stringify(passport, null, 2), filenames.json, 'application/json')}>
                <Download className="size-3.5" aria-hidden />
                JSON
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
