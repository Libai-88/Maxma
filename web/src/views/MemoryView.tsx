import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Download, History, Pencil, Plus, RefreshCw, Search, Upload, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { PageFrame, PageHeader } from '@/components/layout/PageFrame'
import { api } from '@/api'
import { useSessionStore } from '@/stores/session'
import { cn } from '@/lib/utils'
import { createLogger } from '@/utils/logger'
import { toErrorMessage } from '@/utils/error'
import { formatDate } from '@/lib/datetime'
import {
  describeMemoryConflict,
  groupMemoryLedger,
  type MemoryConflictRecord,
  type MemoryLedgerFact,
  type MemoryLedgerSourceProject,
} from '@/lib/memoryLedger'

const log = createLogger('MemoryView')

interface MemoryStats {
  total: number
  categories: Record<string, number>
  scopes?: Record<string, number>
}

type MemoryScopeFilter = 'all' | 'persona' | 'project' | 'session'

const SCOPE_LABELS: Record<MemoryScopeFilter, string> = {
  all: '三层总览',
  persona: '人格层',
  project: '项目层',
  session: '会话层',
}

const MEMORY_EXAMPLES = [
  {
    layer: '人格',
    category: '偏好',
    text: '请记住，回答尽量先给结论，再展开依据。',
  },
  {
    layer: '项目',
    category: '约束',
    text: '请记住，这个项目使用 Bun，不引入 npm 脚本。',
  },
  {
    layer: '会话',
    category: '结论',
    text: '请记住，这次会议的目标是周五前完成迁移。',
  },
]

const PAGE_SIZE = 50

const selectCls =
  'rounded-md border border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-3 py-2 font-mono text-meta text-foreground outline-none transition-colors duration-fast ease-standard focus-visible:border-brand disabled:cursor-not-allowed disabled:opacity-50 [&>option]:bg-[var(--nd-paper)] [&>option]:text-foreground'

function categoryLabel(cat: string): string {
  return cat || '未分类'
}

function compactId(id: string): string {
  if (id.length <= 14) return id
  return `${id.slice(0, 6)}…${id.slice(-5)}`
}

export default function MemoryView() {
  const navigate = useNavigate()
  const sessions = useSessionStore((s) => s.sessions)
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
  const [facts, setFacts] = useState<MemoryLedgerFact[]>([])
  const [projects, setProjects] = useState<MemoryLedgerSourceProject[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [conflictOpen, setConflictOpen] = useState(false)
  const [conflicts, setConflicts] = useState<MemoryConflictRecord[]>([])
  const [conflictLoading, setConflictLoading] = useState(false)
  const [conflictError, setConflictError] = useState('')

  const factsSeq = useRef(0)
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refreshTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const mountedRef = useRef(true)
  const filtersRef = useRef<{ searchQuery: string; categoryFilter: string; scope: MemoryScopeFilter }>({
    searchQuery: '',
    categoryFilter: 'all',
    scope: 'all',
  })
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
        const data = await api.request<MemoryLedgerFact[]>(`/memory${qs ? `?${qs}` : ''}`)
        if (seq !== factsSeq.current || !mountedRef.current) return
        setFacts(Array.isArray(data) ? data : [])
        if (reset) resetPagination()
        setLoadError('')
      } catch (error) {
        if (seq !== factsSeq.current || !mountedRef.current) return
        setLoadError(toErrorMessage(error))
      }
      try {
        const statsData = await api.request<MemoryStats>(`/memory/stats?scope=${sc}`)
        if (seq === factsSeq.current && mountedRef.current) setStats(statsData)
      } catch {
        /* 统计失败不覆盖已经拿到的记忆正文 */
      }
    },
    [resetPagination],
  )

  const loadConflicts = useCallback(async () => {
    setConflictLoading(true)
    try {
      const records = await api.request<MemoryConflictRecord[]>('/memory/conflicts')
      setConflicts(Array.isArray(records) ? records : [])
      setConflictError('')
    } catch (error) {
      setConflictError(toErrorMessage(error))
    } finally {
      setConflictLoading(false)
    }
  }, [])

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

  useEffect(() => {
    let cancelled = false
    void api.listCoworkProjects()
      .then((result) => {
        if (cancelled) return
        setProjects((result.projects ?? []).map((project) => ({ id: project.id, title: project.title })))
      })
      .catch(() => {
        if (!cancelled) setProjects([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  const debouncedSearch = () => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current)
    debounceTimer.current = setTimeout(() => {
      resetPagination()
      void loadFacts()
    }, 300)
  }

  const categoryOptions = useMemo(() => {
    const cats = new Set<string>(Object.keys(stats.categories ?? {}))
    for (const fact of facts) if (fact.category) cats.add(fact.category)
    return [...cats].sort()
  }, [stats.categories, facts])

  const displayFacts = useMemo(() => facts.slice(0, visibleCount), [facts, visibleCount])
  const ledgerSections = useMemo(
    () => groupMemoryLedger(displayFacts, sessions, projects),
    [displayFacts, sessions, projects],
  )
  const hasActiveFilter = Boolean(searchQuery.trim()) || categoryFilter !== 'all' || scope !== 'all'

  const startEdit = (fact: MemoryLedgerFact) => {
    setEditingId(fact.id)
    setEditContent(fact.content)
    setEditCategory(fact.category)
  }

  const cancelEdit = () => {
    setEditingId(null)
    setEditContent('')
    setEditCategory('preference')
  }

  const memoryEntryQuery = (entry: Pick<MemoryLedgerFact, 'scope' | 'source'>): string => {
    const params = new URLSearchParams()
    if (entry.scope) params.set('scope', entry.scope)
    if (entry.source) params.set('source', entry.source)
    const query = params.toString()
    return query ? `?${query}` : ''
  }

  const saveEdit = async (entry: MemoryLedgerFact) => {
    if (savingEdit || !editContent.trim()) return
    setSavingEdit(true)
    try {
      await api.request(`/memory/${encodeURIComponent(entry.id)}${memoryEntryQuery(entry)}`, {
        method: 'PUT',
        body: JSON.stringify({ content: editContent, category: editCategory }),
      })
      setEditingId(null)
      await loadFacts(false)
      toast.success('记忆已更新')
    } catch (error) {
      log.warn('[memory] saveEdit failed:', error)
      toast.error(`记忆保存失败：${toErrorMessage(error)}`)
    } finally {
      setSavingEdit(false)
    }
  }

  const handleDelete = async (entry: MemoryLedgerFact) => {
    if (!(await confirmAction({ title: '删除记忆', message: '确定删除此记忆？', confirmText: '删除', danger: true }))) return
    try {
      await api.request(`/memory/${encodeURIComponent(entry.id)}${memoryEntryQuery(entry)}`, { method: 'DELETE' })
      await loadFacts(false)
      toast.success('记忆已删除')
    } catch (error) {
      log.warn('[memory] delete failed:', error)
      toast.error(`记忆删除失败：${toErrorMessage(error)}`)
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
      toast.success('记忆已导出（人格、项目、会话三层）')
    } catch (error) {
      toast.error(`导出失败：${toErrorMessage(error)}`)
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
    } catch (error) {
      log.warn('[memory] import failed:', error)
      toast.error(`导入失败：${toErrorMessage(error)}`)
    } finally {
      setImporting(false)
      if (importRef.current) importRef.current.value = ''
    }
  }

  const clearFilters = () => {
    setSearchQuery('')
    setCategoryFilter('all')
    setScope('all')
    filtersRef.current = { searchQuery: '', categoryFilter: 'all', scope: 'all' }
    resetPagination()
    void loadFacts(true)
  }

  const openConflictLedger = () => {
    setConflictOpen(true)
    void loadConflicts()
  }

  const prefillMemoryPrompt = () => {
    void navigate('/')
    let attempts = 0
    const apply = () => {
      const composer = document.querySelector<HTMLTextAreaElement>('[data-slot="composer"] textarea')
      if (!composer) {
        attempts += 1
        if (attempts < 24) window.setTimeout(apply, 60)
        return
      }
      window.dispatchEvent(new CustomEvent('maxma:set-composer', { detail: '请记住，' }))
      window.dispatchEvent(new CustomEvent('maxma:focus-composer'))
    }
    window.setTimeout(apply, 40)
  }

  return (
    <PageFrame>
      <PageHeader
        title="记忆"
        description="Maxma 记住了什么、是从哪里知道的，都可以在这里翻一翻。"
        actions={
          <>
            <Button nativeButton={false} variant="outline" size="sm" render={<Link to="/evolution" />}>偏好</Button>
            <input
              ref={importRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              aria-label="导入记忆 JSON"
              onChange={(event) => void handleImport(event.target.files?.[0])}
            />
            <Button variant="ghost" size="sm" onClick={() => void handleExport()}>
              <Download className="mr-1.5 size-3.5" /> 导出
            </Button>
            <Button variant="ghost" size="sm" disabled={importing} onClick={() => importRef.current?.click()}>
              <Upload className="mr-1.5 size-3.5" /> {importing ? '导入中…' : '导入'}
            </Button>
            <Link to="/soul">
              <Button variant="ghost" size="sm">角色设定</Button>
            </Link>
          </>
        }
      />

      <div className="memory-ledger-bar">
        <div className="memory-scope-tabs" role="group" aria-label="按记忆层级筛选">
          {(['all', 'persona', 'project', 'session'] as MemoryScopeFilter[]).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={scope === item}
              onClick={() => {
                setScope(item)
                filtersRef.current.scope = item
                resetPagination()
                void loadFacts(true)
              }}
              className={cn('memory-scope-tab', scope === item && 'is-active')}
            >
              {SCOPE_LABELS[item]}
            </button>
          ))}
        </div>
        <button type="button" className="memory-history-trigger" onClick={openConflictLedger}>
          <History className="size-3.5" aria-hidden />
          变更记录
        </button>
      </div>

      {!loading && (
        <div className="memory-summary">
          <span className="memory-summary__item"><strong>{stats.total}</strong> 条记忆</span>
          {stats.scopes && Object.entries(stats.scopes).filter(([, count]) => count > 0).map(([layer, count]) => (
            <span key={layer} className="memory-summary__item">{SCOPE_LABELS[layer as MemoryScopeFilter] ?? layer} <strong>{count}</strong></span>
          ))}
          {Object.entries(stats.categories ?? {}).filter(([, count]) => count > 0).slice(0, 4).map(([cat, count]) => (
            <span key={cat} className="memory-summary__item">{categoryLabel(cat)} <strong>{count}</strong></span>
          ))}
          {facts.length !== stats.total ? <span className="memory-summary__item">当前列表 <strong>{facts.length}</strong></span> : null}
        </div>
      )}

      <div className="memory-toolbar">
        <label className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            value={searchQuery}
            placeholder="搜索记忆内容"
            aria-label="搜索记忆内容"
            className="memory-search-input"
            onChange={(event) => {
              setSearchQuery(event.target.value)
              filtersRef.current.searchQuery = event.target.value
              debouncedSearch()
            }}
          />
        </label>
        <select
          value={categoryFilter}
          aria-label="按分类筛选记忆"
          className={selectCls}
          onChange={(event) => {
            setCategoryFilter(event.target.value)
            filtersRef.current.categoryFilter = event.target.value
            void loadFacts(true)
          }}
        >
          <option value="all">全部分类</option>
          {categoryOptions.map((cat) => (
            <option key={cat} value={cat}>{categoryLabel(cat)}</option>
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
        <div className="memory-error-panel">
          <div className="text-ui font-medium text-destructive">记忆暂时不可读</div>
          <div className="mt-1 text-meta text-muted-foreground">{loadError}</div>
          <button type="button" className="mt-2 text-ui text-foreground underline underline-offset-4" onClick={() => void loadFacts(true)}>
            重试
          </button>
        </div>
      ) : facts.length === 0 ? (
        hasActiveFilter ? (
          <div className="memory-empty memory-empty--filtered">
            <span className="nd-eyebrow">当前筛选</span>
            <div className="nd-title-sm">没有符合条件的记忆</div>
            <p className="memory-empty__copy">可以清除搜索、层级或分类条件后查看完整账本。</p>
            <Button variant="outline" size="sm" className="mt-4" onClick={clearFilters}>清除筛选</Button>
          </div>
        ) : (
          <div className="memory-empty memory-empty--first">
            <div className="memory-empty__intro">
              <span className="nd-eyebrow">三层记忆账本</span>
              <div className="nd-title-sm">这里还没记下什么</div>
              <p className="memory-empty__copy">
                记忆只会在你明确说出“请记住……”或 Agent 调用记忆工具时写入。每条记忆都保留所属层级、分类、更新时间和能核对的来源。
              </p>
              <Button size="sm" className="mt-4" onClick={prefillMemoryPrompt}>
                <Plus className="size-3.5" /> 从一句“请记住”开始
              </Button>
            </div>
            <div className="memory-example-list" aria-label="记忆示例">
              {MEMORY_EXAMPLES.map((example, index) => (
                <div key={example.layer} className="memory-example">
                  <span className="memory-example__index">{String(index + 1).padStart(2, '0')}</span>
                  <div>
                    <div className="memory-example__meta">
                      <span>{example.layer}</span>
                      <span>{example.category}</span>
                    </div>
                    <p>{example.text}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )
      ) : (
        <>
          <div className="memory-ledger">
            {ledgerSections.map((section, sectionIndex) => (
              <section key={section.key} className="memory-layer" aria-labelledby={`memory-layer-${section.key}`}>
                <header className="memory-layer__head">
                  <div className="memory-layer__title">
                    <span className="memory-layer__ordinal">{String(sectionIndex + 1).padStart(2, '0')}</span>
                    <div>
                      <h2 id={`memory-layer-${section.key}`}>{section.label}</h2>
                      <p>{section.description}</p>
                    </div>
                  </div>
                  <span className="memory-layer__count">{section.entries.length} 条</span>
                </header>

                <div className="memory-entry-list">
                  {section.entries.map((entry, index) => (
                    <article
                      key={entry.id}
                      className={cn('memory-entry', editingId === entry.id && 'is-editing')}
                    >
                      <div className="memory-entry__spine" aria-hidden>
                        <span className="memory-entry__spine-index">{String(index + 1).padStart(2, '0')}</span>
                        <span className="memory-entry__spine-line" />
                      </div>

                      <div className="memory-entry__main">
                        <div className="memory-entry__head">
                          <div className="memory-entry__tags">
                            <span className="cap-tool-chip text-foreground">{categoryLabel(entry.category)}</span>
                            <span className="memory-entry__id" title={entry.id}>#{compactId(entry.id)}</span>
                          </div>
                          {editingId !== entry.id && (
                            <div className="memory-actions">
                              <button
                                type="button"
                                aria-label="编辑记忆"
                                title="编辑"
                                onClick={() => startEdit(entry)}
                                className="rounded-sm p-1.5 text-muted-foreground transition-colors duration-fast ease-standard hover:bg-[var(--nd-paper-sunken)] hover:text-foreground"
                              >
                                <Pencil className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="删除记忆"
                                title="删除"
                                onClick={() => void handleDelete(entry)}
                                className="rounded-sm p-1.5 text-muted-foreground transition-colors duration-fast ease-standard hover:bg-[var(--nd-paper-sunken)] hover:text-destructive"
                              >
                                <X className="size-3.5" />
                              </button>
                            </div>
                          )}
                        </div>

                        {editingId === entry.id ? (
                          <div className="memory-entry__editor">
                            <Textarea rows={4} value={editContent} onChange={(event) => setEditContent(event.target.value)} aria-label="编辑记忆内容" />
                            <div className="flex flex-wrap items-center gap-2">
                              <select value={editCategory} className={selectCls} onChange={(event) => setEditCategory(event.target.value)} aria-label="记忆分类">
                                {categoryOptions.map((cat) => (
                                  <option key={cat} value={cat}>{categoryLabel(cat)}</option>
                                ))}
                              </select>
                              <Button size="sm" disabled={savingEdit || !editContent.trim()} onClick={() => void saveEdit(entry)}>
                                {savingEdit ? '保存中…' : '保存'}
                              </Button>
                              <Button size="sm" variant="ghost" onClick={cancelEdit}>取消</Button>
                            </div>
                          </div>
                        ) : (
                          <div className="memory-content cursor-text" onDoubleClick={() => startEdit(entry)}>{entry.content}</div>
                        )}
                      </div>

                      <aside className="memory-entry__provenance" aria-label="来源与更新时间">
                        <div>
                          <span className="memory-entry__provenance-label">来源</span>
                          <span className="memory-source-kind">{entry.sourceInfo.kindLabel}</span>
                          <strong title={entry.sourceInfo.raw || undefined}>{entry.sourceInfo.label}</strong>
                        </div>
                        <div>
                          <span className="memory-entry__provenance-label">更新</span>
                          <span>{entry.updatedAt ? formatDate(entry.updatedAt, entry.updatedAt) : '未记录时间'}</span>
                        </div>
                      </aside>
                    </article>
                  ))}
                </div>
              </section>
            ))}
          </div>

          {displayFacts.length < facts.length && (
            <div className="mt-5 flex">
              <Button variant="ghost" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
                加载更多（{facts.length - displayFacts.length} 条）
              </Button>
            </div>
          )}
        </>
      )}

      <Dialog open={conflictOpen} onOpenChange={setConflictOpen}>
        <DialogContent className="memory-ledger-drawer">
          <DialogHeader>
            <span className="nd-eyebrow">后端留痕</span>
            <DialogTitle>记忆变更记录</DialogTitle>
            <DialogDescription>
              这里展示合并导入与冲突裁决的原始记录，不改写记忆正文。
            </DialogDescription>
          </DialogHeader>
          <div className="memory-ledger-drawer__toolbar">
            <span>{conflicts.length} 条记录</span>
            <Button variant="ghost" size="xs" disabled={conflictLoading} onClick={() => void loadConflicts()}>
              {conflictLoading ? <Spinner className="size-3" /> : <RefreshCw className="size-3" />} 刷新
            </Button>
          </div>
          <div className="memory-ledger-drawer__body">
            {conflictLoading && conflicts.length === 0 ? (
              <div className="memory-ledger-drawer__state">正在读取变更记录…</div>
            ) : conflictError ? (
              <div className="memory-ledger-drawer__state is-error">
                <p>{conflictError}</p>
                <Button variant="outline" size="xs" onClick={() => void loadConflicts()}>重试</Button>
              </div>
            ) : conflicts.length === 0 ? (
              <div className="memory-ledger-drawer__state">
                <p>还没有导入记录，也没有需要核对的决定。</p>
                <span>发生记忆合并或冲突处理后会出现在这里。</span>
              </div>
            ) : (
              <ol className="memory-change-list">
                {[...conflicts].reverse().map((record, index) => {
                  const view = describeMemoryConflict(record)
                  return (
                    <li key={`${record.timestamp ?? 'record'}-${index}`} className="memory-change-item">
                      <div className="memory-change-item__head">
                        <strong>{view.title}</strong>
                        <time>{record.timestamp ? formatDate(record.timestamp, record.timestamp) : '未记录时间'}</time>
                      </div>
                      <p>{view.detail}</p>
                      {view.facts.length > 0 && (
                        <ul>
                          {view.facts.map((fact) => <li key={fact}>{fact}</li>)}
                        </ul>
                      )}
                    </li>
                  )
                })}
              </ol>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </PageFrame>
  )
}
