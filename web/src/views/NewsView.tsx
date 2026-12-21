import { useEffect, useState } from 'react'
import { GitPullRequest, Tag } from 'lucide-react'
import { api } from '@/api'
import { Skeleton } from '@/components/ui/skeleton'
import type { NewsEntry } from '@/types'
import { createLogger } from '@/utils/logger'
import { useScrollFade } from '@/lib/useScrollFade'

const log = createLogger('NewsView')

const TYPE_LABELS: Record<string, string> = {
  feat: '新功能',
  enhance: '增强',
  fix: '修复',
  refactor: '重构',
  docs: '文档',
}

function NewsCard({ entry }: { entry: NewsEntry }) {
  const paragraphs = entry.description
    .split('。')
    .filter(s => s.trim())
    .map(s => s.trim() + '。')
  return (
    <article className="flex flex-col gap-2.5 border-b border-[var(--nd-rule)] py-4 transition-colors duration-fast ease-standard">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <span className="shrink-0 whitespace-nowrap font-mono text-micro text-muted-foreground">
            {TYPE_LABELS[entry.type] ?? entry.type}
          </span>
          <span className="truncate font-heading text-body leading-tight text-foreground">
            {entry.en_title || entry.title}
          </span>
        </div>
        {entry.version && (
          <span className="shrink-0 font-mono text-micro text-muted-foreground">
            {entry.version}
          </span>
        )}
      </div>
      {entry.en_title && (
        <div className="-mt-0.5 text-ui text-muted-foreground">{entry.title}</div>
      )}
      <div className="flex flex-col gap-1.5">
        {paragraphs.map((p, i) => (
          <p key={i} className="m-0 max-w-[72ch] text-meta leading-relaxed text-muted-foreground">{p}</p>
        ))}
      </div>
      {entry.tags.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {entry.tags.map(tag => (
            <span key={tag} className="inline-flex items-center gap-1 font-mono text-micro text-muted-foreground">
              <Tag className="size-2.5" />{tag}
            </span>
          ))}
        </div>
      )}
      {entry.pr_number != null && (
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 font-mono text-micro text-muted-foreground">
            <GitPullRequest className="size-3" />#{entry.pr_number}
          </span>
        </div>
      )}
    </article>
  )
}

function SkeletonCard() {
  return (
    <div className="border-b border-[var(--nd-rule)] py-4">
      <Skeleton className="mb-3 h-[18px] w-3/5" />
      <Skeleton className="mb-2 h-3 w-full" />
      <Skeleton className="h-3 w-[70%]" />
    </div>
  )
}

export default function NewsView() {
  const [news, setNews] = useState<NewsEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const scrollRef = useScrollFade()

  async function loadNews() {
    setLoading(true)
    setLoadError(false)
    try {
      const res = await api.listNews()
      setNews([...res.news])
    } catch (e) {
      log.error('加载更新动态失败', e)
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void loadNews() }, [])

  const timelineItems = (() => {
    const seen = new Set<string>()
    return news
      .filter(entry => {
        if (!entry.version || seen.has(entry.version)) return false
        seen.add(entry.version)
        return true
      })
      .map(entry => entry.version)
  })()

  return (
    <div ref={scrollRef} className="flex-1 overflow-y-auto scrollbar-thin scroll-fade density-page">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-6">
        <div className="flex items-end justify-between gap-4 border-b border-[var(--nd-rule-strong)] pb-4">
          <div>
            <span className="nd-eyebrow">更新动态</span>
            <h2 className="nd-title">更新动态</h2>
          </div>
          {!loading && !loadError && (
            <span className="font-mono text-micro text-muted-foreground">共 {news.length} 条更新</span>
          )}
        </div>
        <div className="flex flex-col gap-8">
          <div className="flex flex-col">
            {loading ? (
              <div className="flex flex-col">
                {[0, 1, 2].map(i => <SkeletonCard key={i} />)}
              </div>
            ) : loadError ? (
              <div className="border-y border-[var(--nd-rule)] py-10">
                <span className="nd-eyebrow">更新记录</span>
                <div className="nd-title-sm mt-1">加载失败</div>
                <p className="mt-1.5 max-w-[60ch] text-meta leading-relaxed text-muted-foreground">
                  无法获取更新动态，可能是后端未启动或网络异常。
                </p>
                <button
                  type="button"
                  onClick={() => void loadNews()}
                  className="mt-3 rounded-sm border-b border-[var(--nd-rule-strong)] pb-2 font-mono text-micro text-foreground hover:border-brand focus-visible:ring-2 focus-visible:ring-ring/55"
                >
                  重试
                </button>
              </div>
            ) : news.length === 0 ? (
              <div className="border-y border-[var(--nd-rule)] py-10">
                <span className="nd-eyebrow">更新记录</span>
                <div className="nd-title-sm mt-1">暂无更新动态</div>
                <div className="mt-1.5 text-meta text-muted-foreground">Maxma 新版本与功能更新会在这里展示。</div>
              </div>
            ) : (
              <div className="flex flex-col border-t border-[var(--nd-rule)]">
                {news.map(entry => <NewsCard key={entry.id} entry={entry} />)}
              </div>
            )}
          </div>

          {timelineItems.length > 0 && (
            <div className="border-y border-[var(--nd-rule)] py-3">
              <div className="mb-2 font-mono text-micro text-muted-foreground">版本时间轴</div>
              <div className="flex flex-wrap gap-x-5 gap-y-1">
                {timelineItems.map(version => (
                  <div key={version} className="flex items-center gap-2 font-mono text-micro text-foreground">
                    <span className="size-1 shrink-0 bg-primary" />
                    {version}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
