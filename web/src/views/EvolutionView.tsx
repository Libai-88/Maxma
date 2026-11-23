import { useEffect, useState } from 'react'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface EvolutionStats {
  total: number
  active: number
  candidates: number
  paused: number
  avg_confidence: number
}

interface RuleRecord {
  id: string
  rule_text: string
  scope: string
  keywords: string[]
  status: string
  confidence: number
  evidence_count: number
  positive_count: number
  negative_count: number
  last_used_at: string | null
  updated_at: string
}

interface PreviewMatch {
  id: string
  rule_text: string
  scope: string
  confidence: number
  score: number
  matched_keywords: string[]
  scope_matched: boolean
}

/** 自动提炼只认这四种句式——页面上逐字写出来，别让用户猜。 */
const TRIGGER_PATTERNS = [
  '请记住…… / 记住…… / 记一下……',
  '以后…… / 今后…… / 接下来……',
  '我喜欢…… / 我偏好…… / 我的偏好是……',
  '不要…… / 别再…… / 请不要……',
]

function asRule(value: Record<string, unknown>): RuleRecord {
  return {
    id: String(value.id ?? ''),
    rule_text: String(value.rule_text ?? ''),
    scope: String(value.scope ?? 'global'),
    keywords: Array.isArray(value.keywords) ? value.keywords.map(String) : [],
    status: String(value.status ?? 'candidate'),
    confidence: Number(value.confidence ?? 0),
    evidence_count: Number(value.evidence_count ?? 0),
    positive_count: Number(value.positive_count ?? 0),
    negative_count: Number(value.negative_count ?? 0),
    last_used_at: typeof value.last_used_at === 'string' ? value.last_used_at : null,
    updated_at: String(value.updated_at ?? ''),
  }
}

function fmtTime(iso: string | null): string {
  if (!iso) return '未使用'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '未使用'
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export default function EvolutionView() {
  const [rules, setRules] = useState<RuleRecord[]>([])
  const [stats, setStats] = useState<EvolutionStats>({ total: 0, active: 0, candidates: 0, paused: 0, avg_confidence: 0 })
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [learnText, setLearnText] = useState('')
  const [scope, setScope] = useState('global')
  const [notice, setNotice] = useState('')
  const [previewQuery, setPreviewQuery] = useState('')
  const [preview, setPreview] = useState<{ injection: string; matches: PreviewMatch[] } | null>(null)
  const [previewing, setPreviewing] = useState(false)

  async function load() {
    setLoading(true)
    try {
      const [ruleData, statData] = await Promise.all([api.listEvolutionRules('active'), api.getEvolutionStats()])
      setRules(((ruleData.rules ?? []) as Array<Record<string, unknown>>).map(asRule))
      setStats(statData)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '读取行为偏好失败')
    } finally {
      setLoading(false)
    }
  }

  async function learn() {
    const text = learnText.trim()
    if (!text || saving) return
    setSaving(true)
    try {
      const result = await api.learnEvolutionRule(text, scope.trim() || 'global')
      setNotice(result.learned ? '已记录。下一条命中关键词的消息会把它带进上下文。' : '这句话没有被识别为明确的长期偏好——请用页面列出的四种句式。')
      if (result.learned) { setLearnText(''); await load() }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '保存行为偏好失败')
    } finally {
      setSaving(false)
    }
  }

  async function feedback(id: string, value: 'positive' | 'negative') {
    try {
      await api.feedbackEvolutionRule(id, value)
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '更新策略失败')
    }
  }

  async function pause(id: string) {
    try {
      await api.setEvolutionRuleStatus(id, 'paused')
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '暂停策略失败')
    }
  }

  async function runPreview() {
    const q = previewQuery.trim()
    if (!q || previewing) return
    setPreviewing(true)
    try {
      const res = await api.previewEvolution(q)
      setPreview({ injection: res.injection, matches: res.matches })
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '预览失败')
    } finally {
      setPreviewing(false)
    }
  }

  useEffect(() => { void load() }, [])

  return (
    <div className="flex-1 overflow-y-auto scrollbar-thin text-foreground">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-6 py-6">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--nd-rule-strong)] pb-4">
          <div>
            <span className="nd-eyebrow">preferences / learned</span>
            <h1 className="nd-title">行为偏好</h1>
            <p className="nd-prose mt-1 max-w-[64ch]">
              把你说过的明确长期要求存成可验证、可暂停的规则；只有命中关键词时才注入到当次请求，不额外调用模型。
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading}>{loading ? '读取中…' : '刷新'}</Button>
        </header>

        <section className="grid grid-cols-2 divide-x divide-[var(--nd-rule)] border-y border-[var(--nd-rule)] sm:grid-cols-4">
          {[
            { label: '生效规则', value: stats.active },
            { label: '规则总数', value: stats.total },
            { label: '平均置信度', value: `${Math.round(stats.avg_confidence * 100)}%` },
            { label: '已暂停', value: stats.paused },
          ].map((s) => (
            <div key={s.label} className="bg-[var(--nd-paper)] px-3 py-2">
              <div className="font-mono text-title font-medium tabular-nums text-foreground">{s.value}</div>
              <div className="mt-0.5 font-mono text-micro text-muted-foreground">{s.label}</div>
            </div>
          ))}
        </section>

        <section className="border-t border-[var(--nd-rule-strong)] pt-3">
          <h2 className="nd-section-title">它具体怎么工作</h2>
          <ul className="mt-1 list-disc space-y-1.5 pl-5 text-meta leading-relaxed text-muted-foreground">
            <li>只从<strong className="text-foreground">你明确说出的</strong>四种句式里提炼，普通对话不会被拿来猜性格：
              <ul className="mt-1 list-[circle] space-y-0.5 pl-4">
                {TRIGGER_PATTERNS.map((p) => <li key={p}><code className="font-mono text-micro text-foreground">{p}</code></li>)}
              </ul>
            </li>
            <li>每条规则由「一句话 + 作用域 + 自动切词得到的关键词」组成；命中判断是<strong className="text-foreground">字符串包含</strong>，不是模型判断。</li>
            <li>只有 <code className="font-mono text-micro text-foreground">active</code> 且关键词命中的规则才会进入上下文，一次最多 3 条、总长不超过 900 字符。</li>
            <li>「有效 / 降低权重」直接改这条规则的置信度；置信度低于 0.25 会自动暂停。全程不产生额外模型调用。</li>
          </ul>
        </section>

        <section className="border-t border-[var(--nd-rule-strong)] pt-3">
          <h2 className="nd-section-title">预览：这句话会带进哪些偏好</h2>
          <p className="nd-prose max-w-[72ch]">逐字显示会被追加到消息末尾的内容；预览不会修改任何记录。</p>
          <div className="mt-2 flex items-end gap-2">
            <input
              value={previewQuery}
              onChange={(e) => setPreviewQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void runPreview() }}
              placeholder="输入一句话，例如：帮我写一个 Python 脚本"
              className="min-w-[180px] flex-1 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 text-ui text-foreground outline-none focus-visible:border-brand"
            />
            <Button size="sm" onClick={() => void runPreview()} disabled={!previewQuery.trim() || previewing}>
              {previewing ? '预览中…' : '预览注入'}
            </Button>
          </div>
          {preview && (
            <div className="mt-3 flex flex-col gap-2 border-y border-[var(--nd-rule)] py-2">
              {preview.matches.length === 0 ? (
                <p className="font-mono text-micro text-muted-foreground">这句话不会命中任何偏好，注入内容为空。</p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {preview.matches.map((m) => (
                      <span key={m.id} className="inline-flex items-baseline gap-1.5 font-mono text-micro">
                        <span className="text-foreground">{m.matched_keywords.slice(0, 2).join(' / ') || m.scope}</span>
                        <span className="text-muted-foreground">score {m.score}</span>
                      </span>
                    ))}
                  </div>
                  <pre className="max-h-40 overflow-auto border-t border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-2 py-2 font-mono text-micro leading-relaxed whitespace-pre-wrap text-muted-foreground">{preview.injection}</pre>
                </>
              )}
            </div>
          )}
        </section>

        <section className="border-t border-[var(--nd-rule-strong)] pt-3">
          <h2 className="nd-section-title">添加一条长期偏好</h2>
          <p className="nd-prose max-w-[72ch]">与自动提炼用同一套句式；写清楚动作与边界，避免含糊。</p>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <input
              value={learnText}
              onChange={(e) => setLearnText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void learn() }}
              maxLength={4000}
              placeholder="例如：以后回答代码时先给出最小可运行示例"
              className="min-w-[180px] flex-1 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 text-ui text-foreground outline-none focus-visible:border-brand"
            />
            <input
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              maxLength={80}
              placeholder="作用域：global / 编程"
              className="w-[170px] border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-micro text-foreground outline-none focus-visible:border-brand"
            />
            <Button size="sm" onClick={() => void learn()} disabled={!learnText.trim() || saving}>{saving ? '保存中…' : '记录'}</Button>
          </div>
          {notice && <p className="mt-2.5 border-l-2 border-brand py-0.5 pl-3 font-mono text-micro text-foreground">{notice}</p>}
        </section>

        <section className="border-t border-[var(--nd-rule-strong)] pt-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="nd-section-title">生效中的偏好</h2>
              <p className="nd-prose max-w-[72ch]">只有 active 状态会参与注入；可随时暂停或降低权重。</p>
            </div>
          </div>
          {loading ? (
            <p className="py-6 font-mono text-micro text-muted-foreground">正在读取…</p>
          ) : rules.length === 0 ? (
            <p className="border-y border-[var(--nd-rule)] py-6 font-mono text-micro text-muted-foreground">还没有行为偏好。说一句「以后……」或「请记住……」即可开始。</p>
          ) : (
            <div className="mt-1 flex flex-col border-t border-[var(--nd-rule)]">
              {rules.map((rule) => (
                <article key={rule.id} className="border-b border-[var(--nd-rule)] py-3">
                  <div className="flex items-start gap-2.5">
                    <span className={cn('mt-1.5 size-1.5 shrink-0', rule.status === 'active' ? 'bg-primary' : 'bg-muted-foreground')} />
                    <p className="min-w-0 break-words text-ui text-foreground">{rule.rule_text}</p>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-1 pl-4 font-mono text-micro text-muted-foreground">
                    <span className="text-foreground">{rule.scope}</span>
                    <span>置信度 {Math.round(rule.confidence * 100)}%</span>
                    <span>证据 {rule.evidence_count}（+{rule.positive_count} / −{rule.negative_count}）</span>
                    <span>最近使用 {fmtTime(rule.last_used_at)}</span>
                  </div>
                  {rule.keywords.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 pl-4">
                      {rule.keywords.slice(0, 6).map((k) => (
                        <span key={k} className="font-mono text-micro text-muted-foreground">{k}</span>
                      ))}
                      {rule.keywords.length > 6 && <span className="font-mono text-micro text-muted-foreground">+{rule.keywords.length - 6}</span>}
                    </div>
                  )}
                  <div className="mt-1.5 flex flex-wrap justify-end gap-1">
                    <Button variant="ghost" size="xs" onClick={() => void feedback(rule.id, 'positive')}>有效</Button>
                    <Button variant="ghost" size="xs" onClick={() => void feedback(rule.id, 'negative')}>降低权重</Button>
                    <Button variant="ghost" size="xs" className="text-destructive" onClick={() => void pause(rule.id)}>暂停</Button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <p className="border-t border-[var(--nd-rule)] pt-3 text-meta leading-relaxed text-muted-foreground">
          边界：行为偏好只影响提示词，不改变工具权限、审批门与拒止锚的拦截结果；它也不会在后台自己“成长”——没有你的明确句子，规则数量不会增加。
        </p>
      </div>
    </div>
  )
}