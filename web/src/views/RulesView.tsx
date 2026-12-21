import { useEffect, useState } from 'react'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Spinner } from '@/components/ui/spinner'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { showToast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { X } from 'lucide-react'

interface QualityRule {
  id: string
  name: string
  description: string
  language: string
  severity: string
  pattern: string
  enabled: boolean
  source: string
  editable: boolean
}

/** 质量规则：可编辑规则 CRUD（后端校验代码产出）。 */
export default function RulesView() {
  const [rules, setRules] = useState<QualityRule[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState<{ name: string; description: string; language: string; severity: 'error' | 'warning' | 'info'; pattern: string }>({ name: '', description: '', language: 'markdown', severity: 'warning', pattern: '' })
  const [editingId, setEditingId] = useState<string | null>(null)

  const load = async () => {
    setLoading(true)
    setLoadError('')
    try {
      const res = await api.request<{ rules: QualityRule[] }>('/rules')
      setRules(res.rules ?? [])
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
    } finally { setLoading(false) }
  }

  useEffect(() => { void load() }, [])

  const submit = async () => {
    if (!form.name.trim() || !form.description.trim() || !form.pattern.trim()) {
      showToast('请填写名称、说明与匹配模式', 'warning')
      return
    }
    // 前端先验一次正则：后端也会拒，但在这里报错能指出是哪条模式有问题。
    try {
      new RegExp(form.pattern)
    } catch (e) {
      showToast('匹配模式不是合法的正则：' + (e instanceof Error ? e.message : String(e)), 'error')
      return
    }
    setSaving(true)
    try {
      // 编辑时保留原有启停状态：以前这里恒传 enabled:true，用户编辑一条已停用的
      // 自定义规则会被悄悄打开。
      const currentEnabled = rules.find((rule) => rule.id === editingId)?.enabled
      if (editingId) await api.updateRule(editingId, { ...form, ...(currentEnabled !== undefined ? { enabled: currentEnabled } : {}) })
      else await api.createRule({ ...form, enabled: true })
      showToast(editingId ? '已更新' : '已创建')
      setEditingId(null)
      setForm({ name: '', description: '', language: 'markdown', severity: 'warning', pattern: '' })
      await load()
    } catch (e) {
      showToast('保存失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setSaving(false) }
  }

  const toggleRule = async (rule: QualityRule) => {
    try {
      await api.toggleRule(rule.id, !rule.enabled)
      await load()
    } catch (e) {
      showToast('切换失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  const deleteRule = async (id: string) => {
    if (!await confirmAction({ message: '确定删除该规则？', danger: true, confirmText: '删除' })) return
    try {
      await api.deleteRule(id)
      await load()
    } catch (e) {
      showToast('删除失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  return (
    <div className="app-scroll mx-auto w-full max-w-2xl px-6 py-6">
      <header className="mb-5 border-b border-[var(--nd-rule-strong)] pb-4">
        <span className="nd-eyebrow">质量规则</span>
        <h2 className="nd-title">质量规则</h2>
        <p className="nd-prose mt-1 max-w-[64ch]">约束 Agent 写文件的校验规则：Agent 写入内容命中 error 级规则时会被直接拦截，warning 与 info 仅作提示。</p>
      </header>

      {loading ? (
        <div className="py-16" role="status" aria-label="正在读取质量规则"><Spinner /></div>
      ) : loadError ? (
        <div className="border-y border-[var(--nd-rule)] py-8">
          <p className="text-ui text-destructive">读取规则失败：{loadError}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => void load()}>重试</Button>
        </div>
      ) : (
        <>
          <section className="flex flex-col border-t border-[var(--nd-rule)]">
            {rules.map((rule) => (
              <div key={rule.id} className="border-b border-[var(--nd-rule)] py-2.5">
                <div className="flex items-center gap-3">
                  <span className={cn('size-1.5 shrink-0', rule.enabled ? 'bg-primary' : 'bg-muted-foreground')} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-ui font-medium">
                      {rule.name}
                      <span className="ml-2 font-mono text-micro text-muted-foreground">{rule.language} · {rule.severity}{rule.source === 'builtin' ? ' · 内置' : ''}</span>
                    </p>
                    <p className="truncate text-meta text-muted-foreground">{rule.description}</p>
                    {!rule.editable && <p className="mt-0.5 font-mono text-micro text-muted-foreground">内置规则不可编辑</p>}
                  </div>
                  <Switch checked={rule.enabled} onCheckedChange={() => void toggleRule(rule)} disabled={!rule.editable} aria-label={`启用 ${rule.name}`} />
                  {rule.editable && (
                    <Button variant="ghost" size="xs" onClick={() => { setEditingId(rule.id); setForm({ name: rule.name, description: rule.description, language: rule.language, severity: (rule.severity === 'error' || rule.severity === 'info' ? rule.severity : 'warning'), pattern: rule.pattern }) }}>
                      编辑
                    </Button>
                  )}
                  {rule.editable && <Button variant="ghost" size="icon-sm" aria-label="删除规则" onClick={() => void deleteRule(rule.id)}><X /></Button>}
                </div>
              </div>
            ))}
            {rules.length === 0 && (
              <p className="border-b border-[var(--nd-rule)] py-8 text-caption text-muted-foreground">
                还没有规则。把反复交代的要求写成一条（比如「回答先给结论」），以后就不必每轮再说。
              </p>
            )}
          </section>

          <section className="mt-5 border-t border-[var(--nd-rule-strong)] pt-3">
            <h3 className="nd-section-title">{editingId ? '编辑规则' : '新建规则'}</h3>
            <div className="mt-2 flex flex-col gap-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="font-mono text-micro text-muted-foreground">名称
                  <Input className="mt-1" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </label>
                <label className="font-mono text-micro text-muted-foreground">语言
                  <select className="mt-1 h-8 w-full border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 font-mono text-micro outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-ring/35" value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })} aria-label="语言">
                    {['markdown', 'python', 'typescript', 'javascript'].map((l) => <option key={l} value={l}>{l}</option>)}
                  </select>
                </label>
                <label className="font-mono text-micro text-muted-foreground">严重度
                  <select className="mt-1 h-8 w-full border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 font-mono text-micro outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-ring/35" value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value as 'error' | 'warning' | 'info' })} aria-label="严重度">
                    {['info', 'warning', 'error'].map((l) => <option key={l} value={l}>{l}</option>)}
                  </select>
                </label>
              </div>
              <label className="block font-mono text-micro text-muted-foreground">描述
                <Input className="mt-1" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
              </label>
              <label className="block font-mono text-micro text-muted-foreground">匹配模式（正则）
                <textarea className="mt-1 w-full border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-2 font-mono text-micro outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-ring/35" rows={3} value={form.pattern} onChange={(e) => setForm({ ...form, pattern: e.target.value })} />
              </label>
              <div className="flex justify-end gap-2">
                {editingId && <Button variant="ghost" size="sm" onClick={() => { setEditingId(null); setForm({ name: '', description: '', language: 'markdown', severity: 'warning', pattern: '' }) }}>取消</Button>}
                <Button size="sm" disabled={saving} onClick={() => void submit()}>{saving ? <Spinner className="size-3" /> : null} 保存</Button>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  )
}
