/**
 * components/extensions/SkillMarket.tsx - 社区技能市场。
 *
 * 从 `views/ExtensionView.tsx` 抽出(体量棘轮)。**逻辑未改**,只是搬家。
 *
 * 状态由 `useSkillMarket` 持有并留在页面层,所以切 tab 回来搜索结果还在。
 */

import { ExternalLink } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { SkillMarketState } from '@/components/extensions/useSkillMarket'

export function SkillMarket({
  state,
  installedSkillNames,
}: {
  state: SkillMarketState
  installedSkillNames: Set<string>
}) {
  const totalPages = Math.ceil(state.total / state.pageSize)
  return (
    <div className="mb-6 border-y border-[var(--nd-rule)] py-3">
      <div className="mb-4 border-l-2 border-brand py-1.5 pl-3">
        <strong className="font-mono text-micro text-foreground">Maxma 随包 Skills</strong>
        <span className="mt-1 block text-meta leading-relaxed text-muted-foreground">
          编码、调试、执行流程、研究、文档、表格和安全审计能力已内置，无需下载或额外服务。
        </span>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-[var(--nd-rule)] pb-2">
        <div>
          <h3 className="m-0 font-mono text-micro text-foreground">可选社区技能市场</h3>
          <p className="mb-0 mt-1 text-meta text-muted-foreground">按需搜索并安装社区共享的 Agent Skills</p>
        </div>
        <a href="https://skillhub.cn" target="_blank" rel="noreferrer" className="flex items-center gap-1 font-mono text-micro text-foreground underline underline-offset-4">
          打开市场 <ExternalLink className="size-3" />
        </a>
      </div>
      <div className="my-3 flex items-end gap-2">
        <Input
          aria-label="搜索技能"
          value={state.skillQuery}
          placeholder="搜索中文或英文技能"
          onChange={(e) => state.setSkillQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') state.search()
          }}
        />
        <Button variant="outline" disabled={state.loading} onClick={state.search} className="shrink-0">
          {state.loading ? '搜索中…' : '搜索'}
        </Button>
      </div>
      {state.error ? (
        <p role="alert" className="border-l-2 border-destructive py-1.5 pl-3 font-mono text-micro text-destructive">{state.error}</p>
      ) : state.loading ? (
        <div role="status" className="py-6 font-mono text-micro text-muted-foreground">正在搜索 SkillHub…</div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] border-t border-[var(--nd-rule)]">
          {state.skills.map((item) => {
            const installed = installedSkillNames.has(item.slug)
            return (
              <article key={item.slug} className="min-w-0 border-b border-r border-[var(--nd-rule)] py-3 pr-3 sm:pr-4">
                <div className="flex items-baseline justify-between gap-2">
                  <strong className="truncate text-ui text-foreground">{item.name || item.slug}</strong>
                  <span className="shrink-0 font-mono text-micro text-muted-foreground">{item.source === 'official' ? '官方' : '社区'}</span>
                </div>
                <p className="my-1.5 min-h-[3.4em] text-meta leading-relaxed text-muted-foreground">
                  {item.description_zh || item.description || '暂无简介'}
                </p>
                <div className="flex gap-2.5 font-mono text-micro text-muted-foreground">
                  <span>{item.ownerName || 'SkillHub'}</span>
                  <span>↓ {Number(item.downloads || 0).toLocaleString()}</span>
                  <span>★ {Number(item.stars || 0).toLocaleString()}</span>
                </div>
                <Button
                  size="sm"
                  variant={installed ? 'ghost' : 'default'}
                  className="mt-2 w-full"
                  disabled={state.installing === item.slug || installed}
                  onClick={() => state.install(item)}
                >
                  {installed ? '已安装' : state.installing === item.slug ? '安装中…' : '下载并安装'}
                </Button>
              </article>
            )
          })}
          {state.skills.length === 0 && (
            <div className="col-span-full py-6 font-mono text-micro text-muted-foreground">输入关键词搜索 SkillHub 中的技能。</div>
          )}
          {state.total > state.pageSize && (
            <div className="col-span-full flex items-center justify-center gap-3 pt-3 font-mono text-micro text-muted-foreground">
              <Button size="xs" variant="ghost" disabled={state.page <= 1 || state.loading} onClick={() => state.changePage(-1)}>
                上一页
              </Button>
              <span>第 {state.page} 页，共 {totalPages} 页</span>
              <Button
                size="xs"
                variant="ghost"
                disabled={state.page * state.pageSize >= state.total || state.loading}
                onClick={() => state.changePage(1)}
              >
                下一页
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}