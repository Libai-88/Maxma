import { useEffect, useState } from 'react'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Disclosure, PageFrame, PageHeader, PageSection } from '@/components/layout/PageFrame'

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
  /** 读取失败单独记：此前写进 notice（只显示在「加一条偏好」区），
   *  用户看到的却是「还没有行为偏好 + 统计全 0」。 */
  const [loadError, setLoadError] = useState('')
  const [previewQuery, setPreviewQuery] = useState('')
  const [preview, setPreview] = useState<{ injection: string; matches: PreviewMatch[] } | null>(null)
  const [previewing, setPreviewing] = useState(false)

  async function load() {
    setLoading(true)
    try {
      const [ruleData, statData] = await Promise.all([api.listEvolutionRules('active'), api.getEvolutionStats()])
      setRules(((ruleData.rules ?? []) as Array<Record<string, unknown>>).map(asRule))
      setStats(statData)
      setLoadError('')
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '读取行为偏好失败')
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
    <PageFrame>
      <PageHeader
        title="行为偏好"
        description="有些事你交代过几次，Maxma 会把它们记成偏好。这里能看见它什么时候会想起。"
        actions={<Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading}>{loading ? '读取中…' : '刷新'}</Button>}
      />

      <div className="metric-overview">
        {[
          { label: '生效规则', value: stats.active },
          { label: '规则总数', value: stats.total },
          { label: '平均置信度', value: `${Math.round(stats.avg_confidence * 100)}%` },
          { label: '已暂停', value: stats.paused },
        ].map((s) => (
          <div key={s.label} className="metric-kpi">
            <div className="metric-kpi-label">{s.label}</div>
            <div className="metric-kpi-value">{s.value}</div>
          </div>
        ))}
      </div>

      <PageSection
        title="预览会带进什么"
        description="随便写一句，看看 Maxma 会想起哪些偏好，又会补进什么。这里可以放心试。"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Input
            value={previewQuery}
            onChange={(e) => setPreviewQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void runPreview() }}
            placeholder="例如：帮我写一个 Python 脚本"
            aria-label="预览输入"
          />
          <Button size="sm" className="sm:shrink-0" onClick={() => void runPreview()} disabled={!previewQuery.trim() || previewing}>
            {previewing ? '预览中…' : '预览注入'}
          </Button>
        </div>
        {preview && (
          <div className="mt-3">
            {preview.matches.length === 0 ? (
              <p className="evolution-empty">这句话不会命中任何偏好，注入内容为空。</p>
            ) : (
              <div className="evolution-preview">
                <div className="flex flex-wrap gap-2">
                  {preview.matches.map((m) => (
                    <span key={m.id} className="cap-tool-chip">
                      {m.matched_keywords.slice(0, 2).join(' / ') || m.scope} · 分数 {m.score}
                    </span>
                  ))}
                </div>
                <pre>{preview.injection}</pre>
              </div>
            )}
          </div>
        )}
      </PageSection>

      <PageSection
        title="加一条长期偏好"
        description="与自动提炼使用同一套句式：写清楚动作与边界，避免「尽量好一点」这种无法验证的描述。"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Input
            value={learnText}
            onChange={(e) => setLearnText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void learn() }}
            maxLength={4000}
            placeholder="例如：以后回答代码时先给出最小可运行示例"
            aria-label="偏好内容"
          />
          <Input
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            maxLength={80}
            placeholder="作用域：global / 编程"
            className="font-mono sm:w-[190px] sm:shrink-0"
            aria-label="作用域"
          />
          <Button size="sm" className="sm:shrink-0" onClick={() => void learn()} disabled={!learnText.trim() || saving}>{saving ? '保存中…' : '记录'}</Button>
        </div>
        {notice && <p role="status" className="mt-3 border-l-2 border-brand py-0.5 pl-3 font-mono text-micro text-foreground">{notice}</p>}
        <Disclosure title="允许的四种句式与注入边界" summary="明确说出的长期要求才会被提炼；字符串匹配，不额外调用模型" className="mt-4">
          <ul className="evolution-explainer">
            {TRIGGER_PATTERNS.map((p) => <li key={p}><code>{p}</code></li>)}
            <li>每条规则由「一句话 + 作用域 + 关键词」组成；命中判断是字符串包含，不是模型判断。</li>
            <li>只有 <code>active</code> 且关键词命中的规则进入上下文，一次最多 3 条、总长不超过 900 字符。</li>
            <li>「有效 / 降低权重」改变置信度；低于 0.25 会自动暂停。全程不产生额外模型调用。</li>
          </ul>
        </Disclosure>
      </PageSection>

      <PageSection
        title="生效中的偏好"
        description="启用的偏好才会用在对话里。你可以随时暂停，也可以让它少起点作用。"
        actions={<span className="nd-meta">{rules.length} 条生效</span>}
      >
        {loading ? (
          <p className="evolution-empty">正在读取…</p>
        ) : loadError ? (
          <div role="alert">
            <p className="evolution-empty text-destructive">读取行为偏好失败：{loadError}</p>
            <Button variant="outline" size="sm" className="mt-2" onClick={() => void load()}>重试</Button>
          </div>
        ) : rules.length === 0 ? (
          <p className="evolution-empty">还没有行为偏好。说一句「以后……」或「请记住……」即可开始。</p>
        ) : (
          <div className="memory-list">
            {rules.map((rule) => (
              <article key={rule.id} className="memory-card">
                <div className="memory-card-head">
                  <div className="memory-card-tags">
                    <span className="cap-tool-chip">{rule.scope}</span>
                    <span className="cap-tool-chip">置信度 {Math.round(rule.confidence * 100)}%</span>
                    <span className="cap-tool-chip">证据 {rule.evidence_count}</span>
                  </div>
                  <div className="memory-actions">
                    <Button variant="ghost" size="xs" onClick={() => void feedback(rule.id, 'positive')}>有效</Button>
                    <Button variant="ghost" size="xs" onClick={() => void feedback(rule.id, 'negative')}>降低权重</Button>
                    <Button variant="ghost" size="xs" className="text-destructive" onClick={() => void pause(rule.id)}>暂停</Button>
                  </div>
                </div>
                <p className="memory-content">{rule.rule_text}</p>
                <div className="memory-meta">
                  <span>证据 {rule.evidence_count}（+{rule.positive_count} / −{rule.negative_count}）</span>
                  <span>最近使用 {fmtTime(rule.last_used_at)}</span>
                  {rule.keywords.length > 0 ? <span>关键词 {rule.keywords.slice(0, 6).join(' / ')}{rule.keywords.length > 6 ? ` +${rule.keywords.length - 6}` : ''}</span> : null}
                </div>
              </article>
            ))}
          </div>
        )}
      </PageSection>

      <p className="page-footnote">边界：行为偏好只影响提示词，不改变工具权限、审批门与拒止锚的拦截结果；没有你的明确句子，规则数量不会增加。</p>
    </PageFrame>
  )
}
