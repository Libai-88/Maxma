import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Download, Pencil, Search, Upload, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Skeleton } from '@/components/ui/skeleton'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { PageFrame, PageHeader } from '@/components/layout/PageFrame'
import { api } from '@/api'
import { createLogger } from '@/utils/logger'
import { toErrorMessage } from '@/utils/error'

const log = createLogger('MemoryView')

interface MemoryFact {
  id: string
  content: string
  category: string
  updatedAt: string
  scope?: 'persona' | 'project' | 'session'
  source?: string
}

interface MemoryStats {
  total: number
  categories: Record<string, number>
  scopes?: Record<string, number>
}

type MemoryScopeFilter = 'all' | 'persona' | 'project' | 'session'

const SCOPE_LABELS: Record<MemoryScopeFilter, string> = {
  all: '全部',
  persona: '人格',
  project: '项目',
  session: '会话',
}

const PAGE_SIZE = 50

const selectCls =
  'border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-2 font-mono text-meta text-foreground outline-none transition-colors duration-fast ease-standard focus-visible:border-brand disabled:cursor-not-allowed disabled:opacity-50 [&>option]:bg-[var(--nd-paper)] [&>option]:text-foreground'

function categoryLabel(cat: string): string {
  return cat || '未分类'
}

function formatTime(t: string): string {
  if (!t) return ''
  try {
    return new Date(t).toLocaleDateString('zh-CN')
  } catch {
    return t
  }
}

export default function MemoryView() {
  const [searchQuery, setSearchQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [scope, setScope] = useState<MemoryScopeFilter>('all')
  const [importing, setImporting] = useState(false)
  const importRef = useRef<HTMLInputElement>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [editContent, setEditContent] = useState('')
  const [editCategory, setEditCategory] = useState('preference')
  const [stats, setStats] = useState<MemoryStats>({ total: 0, categories: {} })
  const [facts, setFacts] = useState<MemoryFact[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)

  const factsSeq = useRef(0)
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refreshTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const mountedRef = useRef(true)
  const filtersRef = useRef<{ searchQuery: string; categoryFilter: string; scope: MemoryScopeFilter }>({ searchQuery: '', categoryFilter: 'all', scope: 'all' })
  filtersRef.current = { searchQuery, categoryFilter, scope }

  const resetPagination = useCallback(() => setVisibleCount(PAGE_SIZE), [])

  const loadFacts = useCallback(
    async (reset = true) => {
      const seq = ++factsSeq.current
      const { searchQuery: q0, categoryFilter: cf, scope: sc } = filtersRef.current
      try {
        const q = q0.trim()
        const cat = cf !== 'all' ? cf : undefined
        const params = new URLSearchParams()
        if (q) params.set('q', q)
        if (cat) params.set('category', cat)
        if (sc !== 'all') params.set('scope', sc)
        const qs = params.toString()
        const data = await api.request<MemoryFact[]>(`/memory${qs ? '?' + qs : ''}`)
        if (seq !== factsSeq.current || !mountedRef.current) return
        setFacts(Array.isArray(data) ? data : [])
        if (reset) resetPagination()
        setLoadError('')
      } catch (e) {
        if (seq !== factsSeq.current || !mountedRef.current) return
        setLoadError(toErrorMessage(e))
      }
      try {
        const statsData = await api.request<MemoryStats>(`/memory/stats?scope=${sc}`)
        if (seq === factsSeq.current && mountedRef.current) setStats(statsData)
      } catch {
        /* ignore */
      }
    },
    [resetPagination],
  )

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    void (async () => {
      setLoading(true)
      await loadFacts()
      if (cancelled || !mountedRef.current) return
      setLoading(false)
      refreshTimer.current = setInterval(() => {
        if (!document.hidden) void loadFacts(false)
      }, 15000)
    })()
    return () => {
      cancelled = true
      mountedRef.current = false
      if (refreshTimer.current) window.clearInterval(refreshTimer.current)
      if (debounceTimer.current) clearTimeout(debounceTimer.current)
    }
  }, [loadFacts])

  const debouncedSearch = () => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current)
    debounceTimer.current = setTimeout(() => {
      resetPagination()
      void loadFacts()
    }, 300)
  }

  const categoryOptions = useMemo(() => {
    const cats = new Set<string>(Object.keys(stats.categories ?? {}))
    for (const f of facts) if (f.category) cats.add(f.category)
    return [...cats].sort()
  }, [stats.categories, facts])

  const displayFacts = useMemo(() => facts.slice(0, visibleCount), [facts, visibleCount])

  const startEdit = (fact: MemoryFact) => {
    setEditingId(fact.id)
    setEditContent(fact.content)
    setEditCategory(fact.category)
  }

  const cancelEdit = () => {
    setEditingId(null)
    setEditContent('')
    setEditCategory('preference')
  }

  const saveEdit = async (id: string) => {
    if (savingEdit) return
    setSavingEdit(true)
    try {
      await api.request(`/memory/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({ content: editContent, category: editCategory }),
      })
      setEditingId(null)
      await loadFacts(false)
      toast.success('记忆已更新')
    } catch (e) {
      log.warn('[memory] saveEdit failed:', e)
      toast.error('记忆保存失败: ' + toErrorMessage(e))
    } finally {
      setSavingEdit(false)
    }
  }

  const handleDelete = async (id: string) => {
    if (!(await confirmAction({ title: '删除记忆', message: '确定删除此记忆？', confirmText: '删除', danger: true }))) return
    try {
      await api.request(`/memory/${encodeURIComponent(id)}`, { method: 'DELETE' })
      await loadFacts(false)
      toast.success('记忆已删除')
    } catch (e) {
      log.warn('[memory] delete failed:', e)
      toast.error('记忆删除失败: ' + toErrorMessage(e))
    }
  }

  const handleExport = async () => {
    try {
      const bundle = await api.request<Record<string, unknown>>('/memory/export')
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `maxma-memory-${new Date().toISOString().slice(0, 10)}.json`
      link.click()
      URL.revokeObjectURL(url)
      toast.success('记忆已导出（人格/项目/会话三层）')
    } catch (e) {
      toast.error('导出失败: ' + toErrorMessage(e))
    }
  }

  const handleImport = async (file: File | undefined) => {
    if (!file) return
    setImporting(true)
    try {
      const text = await file.text()
      const bundle = JSON.parse(text) as unknown
      const result = await api.request<{ persona: number; projects: number; sessions: number }>('/memory/import', {
        method: 'POST',
        body: JSON.stringify({ bundle, mode: 'merge' }),
      })
      await loadFacts(true)
      toast.success(`已合并导入：人格 ${result.persona} 条、项目 ${result.projects} 个、会话 ${result.sessions} 个`)
    } catch (e) {
      log.warn('[memory] import failed:', e)
      toast.error('导入失败: ' + toErrorMessage(e))
    } finally {
      setImporting(false)
      if (importRef.current) importRef.current.value = ''
    }
  }

  return (
    <PageFrame>
      <PageHeader
        eyebrow="memory"
        title="记忆"
        description="你让它记住的事都在这儿：偏好、背景、做过的决定。人格 / 项目 / 会话三层分开看，每条都能改、能删。"
        actions={
          <>
            <input
              ref={importRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              aria-label="导入记忆 JSON"
              onChange={(e) => void handleImport(e.target.files?.[0])}
            />
            <Button variant="ghost" size="sm" onClick={() => void handleExport()}>
              <Download className="mr-1.5 size-3.5" /> 导出
            </Button>
            <Button variant="ghost" size="sm" disabled={importing} onClick={() => importRef.current?.click()}>
              <Upload className="mr-1.5 size-3.5" /> {importing ? '导入中…' : '导入'}
            </Button>
            {/* 角色设定页（/soul）建好之后一直没有入口：路由在，但侧栏与命令面板
                都没链过去，等于不存在。放在这里是因为「人格」和「记忆」本来就是
                同一件事的两面——记忆里存的偏好，塑造的是这个人格。 */}
            <Link to="/soul">
              <Button variant="ghost" size="sm">角色设定</Button>
            </Link>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-1 border-b border-[var(--nd-rule)] pb-2">
        {(['all', 'persona', 'project', 'session'] as MemoryScopeFilter[]).map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={scope === item}
            onClick={() => { setScope(item); filtersRef.current.scope = item; resetPagination(); void loadFacts(true) }}
            className={`border-b-2 px-3 py-1.5 text-ui transition-colors duration-fast ${scope === item ? 'border-brand text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          >
            {SCOPE_LABELS[item]}
          </button>
        ))}
      </div>

      {!loading && (
        <div className="memory-summary">
          <span className="memory-summary__item"><strong>{stats.total}</strong> 条记忆</span>
          {Object.entries(stats.categories ?? {}).filter(([, count]) => count > 0).map(([cat, count]) => (
            <span key={cat} className="memory-summary__item">{categoryLabel(cat)} <strong>{count}</strong></span>
          ))}
          {facts.length !== stats.total ? <span className="memory-summary__item">当前列表 <strong>{facts.length}</strong></span> : null}
        </div>
      )}

      <div className="memory-toolbar border-b border-[var(--nd-rule)] pb-3">
        <label className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            value={searchQuery}
            placeholder="搜索记忆内容"
            aria-label="搜索记忆内容"
            className="w-full border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] py-2 pl-8 pr-2 text-ui text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-brand"
            onChange={(e) => {
              setSearchQuery(e.target.value)
              filtersRef.current.searchQuery = e.target.value
              debouncedSearch()
            }}
          />
        </label>
        <select
          value={categoryFilter}
          aria-label="按分类筛选记忆"
          className={selectCls}
          onChange={(e) => {
            setCategoryFilter(e.target.value)
            filtersRef.current.categoryFilter = e.target.value
            void loadFacts(true)
          }}
        >
          <option value="all">全部分类</option>
          {categoryOptions.map((cat) => (
            <option key={cat} value={cat}>
              {categoryLabel(cat)}
            </option>
          ))}
        </select>
      </div>

      {loading ? (
        <div role="status" aria-live="polite" aria-label="正在加载记忆">
          <span className="sr-only">正在加载记忆…</span>
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="grid gap-2.5 border-b border-[var(--nd-rule)] py-4">
              <Skeleton className="h-3 w-[88%]" />
              <Skeleton className="h-3 w-[62%]" />
              <Skeleton className="h-2 w-[28%]" />
            </div>
          ))}
        </div>
      ) : loadError ? (
        <div className="border-l-2 border-destructive py-3 pl-4">
          <div className="text-ui font-medium text-destructive">加载失败</div>
          <div className="mt-1 text-meta text-muted-foreground">{loadError}</div>
          <button type="button" className="mt-2 text-ui text-foreground underline underline-offset-4" onClick={() => void loadFacts(true)}>
            重试
          </button>
        </div>
      ) : facts.length === 0 ? (
        <div className="memory-empty">
          <span className="nd-eyebrow">memory / 00</span>
          <div className="nd-title-sm">{searchQuery ? '未匹配到记忆' : '暂无记忆数据'}</div>
          <p className="memory-empty__copy">
            {!searchQuery ? '记忆只在你明确要求（“记住……”）或 Agent 调用 remember_memory 时写入，不会自行推断。' : '尝试其他搜索词或清除筛选条件。'}
          </p>
          <Link to="/" className="memory-empty__link">
            返回对话 →
          </Link>
        </div>
      ) : (
        <>
          <div className="memory-list">
            {displayFacts.map((fact) => {
              const scopeLabel = fact.scope === 'persona' ? '人格' : fact.scope === 'project' ? '项目' : fact.scope === 'session' ? '会话' : ''
              return (
                <article key={fact.id} className="memory-card group">
                  <div className="memory-card-head">
                    <div className="memory-card-tags">
                      <span className="cap-tool-chip text-foreground">{categoryLabel(fact.category)}</span>
                      {scopeLabel ? <span className="cap-tool-chip">{scopeLabel}</span> : null}
                      {fact.source ? <span className="nd-meta">{fact.source}</span> : null}
                    </div>
                    {editingId !== fact.id && (
                      <div className="memory-actions">
                        <button
                          type="button"
                          aria-label="编辑记忆"
                          title="编辑"
                          onClick={() => startEdit(fact)}
                          className="rounded-sm p-1.5 text-muted-foreground transition-colors duration-fast ease-standard hover:bg-[var(--nd-paper-sunken)] hover:text-foreground"
                        >
                          <Pencil className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label="删除记忆"
                          title="删除"
                          onClick={() => void handleDelete(fact.id)}
                          className="rounded-sm p-1.5 text-muted-foreground transition-colors duration-fast ease-standard hover:bg-[var(--nd-paper-sunken)] hover:text-destructive"
                        >
                          <X className="size-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {editingId === fact.id ? (
                    <div className="mt-3 flex flex-col gap-2">
                      <Textarea rows={4} value={editContent} onChange={(e) => setEditContent(e.target.value)} aria-label="编辑记忆内容" />
                      <div className="flex flex-wrap items-center gap-2">
                        <select value={editCategory} className={selectCls} onChange={(e) => setEditCategory(e.target.value)} aria-label="记忆分类">
                          {categoryOptions.map((cat) => (
                            <option key={cat} value={cat}>{categoryLabel(cat)}</option>
                          ))}
                        </select>
                        <Button size="sm" disabled={savingEdit} onClick={() => void saveEdit(fact.id)}>{savingEdit ? '保存中…' : '保存'}</Button>
                        <Button size="sm" variant="ghost" onClick={cancelEdit}>取消</Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="memory-content cursor-text" onDoubleClick={() => startEdit(fact)}>{fact.content}</div>
                      <div className="memory-meta">
                        <span>更新于 {formatTime(fact.updatedAt)}</span>
                        <span>双击正文可编辑</span>
                      </div>
                    </>
                  )}
                </article>
              )
            })}
          </div>
          {displayFacts.length < facts.length && (
            <div className="mt-4 flex">
              <Button variant="ghost" onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}>
                加载更多（{facts.length - displayFacts.length} 条）
              </Button>
            </div>
          )}
        </>
      )}
    </PageFrame>
  )
}

