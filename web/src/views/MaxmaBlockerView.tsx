import { useEffect, useState } from 'react'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { Input } from '@/components/ui/input'
import type { BlockerEntry } from '@/types'
import { createLogger } from '@/utils/logger'

const log = createLogger('MaxmaBlockerView')

const codeCls = 'rounded-sm bg-muted px-2 py-1 font-mono text-code'
const strongCls = 'font-semibold text-foreground'

export default function MaxmaBlockerView() {
  const [showForm, setShowForm] = useState(false)
  const [entries, setEntries] = useState<BlockerEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [formPath, setFormPath] = useState('')
  const [formDesc, setFormDesc] = useState('')

  async function loadEntries() {
    setLoading(true)
    setLoadError('')
    try {
      const res = await api.listBlockers()
      setEntries(Array.isArray(res.entries) ? res.entries : [])
    } catch (e) {
      log.error('加载拒止锚失败', e)
      setLoadError(e instanceof Error ? e.message : '读取拒止锚失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadEntries()
  }, [])

  function startAdd() {
    setFormPath('')
    setFormDesc('')
    setFormError('')
    setShowForm(true)
  }

  function cancelForm() {
    setShowForm(false)
  }

  async function pickDir() {
    try {
      const bridge = window.maxmaDesktop
      if (!bridge?.pickPath) {
        setFormError('目录选择只在 Maxma 桌面端可用；Web 端请手动填写路径。')
        return
      }
      const picked = await bridge.pickPath('folder')
      if (picked.canceled || !picked.path) return
      setFormPath(picked.path)
      setFormError('')
    } catch (e) {
      setFormError(e instanceof Error ? `选择目录失败：${e.message}` : '选择目录失败')
    }
  }

  async function handleSave() {
    if (!formPath.trim()) return
    setSaving(true)
    setFormError('')
    try {
      await api.addBlocker({ path: formPath.trim(), description: formDesc.trim() })
      await loadEntries()
      setShowForm(false)
    } catch (e) {
      setFormError(e instanceof Error ? e.message : '创建失败')
    } finally {
      setSaving(false)
    }
  }

  async function confirmDelete(i: number) {
    const ok = await confirmAction({
      title: '解除拒止',
      message: `确定解除对此目录的拒止？\n${entries[i].path}\n\nMaxmaBlocker 标记文件将被删除。`,
      confirmText: '解除',
      danger: true,
    })
    if (!ok) return
    try {
      await api.deleteBlocker(i)
      setEntries((prev) => prev.filter((_, idx) => idx !== i))
    } catch (e) {
      log.error('删除失败', e)
    }
  }

  return (
    <div className="h-full overflow-y-auto scrollbar-thin">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 py-6">
        {!showForm ? (
          <>
            <div className="flex items-start justify-between gap-4 border-b border-[var(--nd-rule-strong)] pb-4">
              <div>
                <span className="nd-eyebrow">安全边界</span>
                <h2 className="nd-title">拒止锚</h2>
                <p className="mt-1 font-mono text-micro text-muted-foreground">MaxmaBlocker</p>
              </div>
              <Button variant="outline" onClick={startAdd}>添加</Button>
            </div>

            <details open className="border-y border-[var(--nd-rule)] py-2">
              <summary className="cursor-pointer select-none py-1 font-mono text-micro text-muted-foreground">
                什么是拒止锚？什么时候需要用到？
              </summary>
              <div className="flex flex-col gap-2 py-2 text-meta leading-relaxed text-muted-foreground">
                <p>
                  拒止锚（MaxmaBlocker）是 Maxma 的<strong className={strongCls}>执行阻断标记</strong>——在某个目录中放置一个名为 <code className={codeCls}>.maxma_blocker</code> 的标记文件后，AI 的文件类工具调用一旦指向该目录及其子目录，<strong className={strongCls}>会在执行开始前被拦下</strong>，拒绝原因会回给模型。
                </p>
                <p>
                  可以把它理解为 AI 的"禁区铁门"：会话权限模式决定"要不要先问你"，拒止锚决定"问了也不放行"——即使会话切到 <code className={codeCls}>auto</code>（不再弹确认），拒止锚照样拦截。
                </p>
                <p><strong className={strongCls}>典型使用场景</strong>：</p>
                <ul className="list-disc space-y-1 pl-6">
                  <li><strong className={strongCls}>含敏感信息的财务 / 证件目录</strong>——银行流水、身份证扫描件、合同等，即使模型拿到了文件工具的批准也读不到。</li>
                  <li><strong className={strongCls}>私人日记 / 心理咨询笔记目录</strong>——属于绝对隐私，不应被 AI 工具触碰。</li>
                  <li><strong className={strongCls}>密钥 / 凭证目录</strong>——<code className={codeCls}>.ssh</code>、<code className={codeCls}>.aws</code>、GPG 密钥等，避免任何 AI 误读。</li>
                  <li><strong className={strongCls}>正在实验 / 不稳定的项目目录</strong>——避免 AI 误改或误读未完成的代码。</li>
                </ul>
                <p className="border-l-2 border-brand py-1 pl-3 font-mono text-micro">
                  拒止锚划定"绝对不能碰哪里"；除此之外没有预先放行清单——一次文件操作能不能落地，取决于会话权限模式（默认「每次确认」）。
                </p>
              </div>
            </details>

            <details className="border-y border-[var(--nd-rule)] py-2">
              <summary className="cursor-pointer select-none py-1 font-mono text-micro text-muted-foreground">
                规则说明
              </summary>
              <div className="flex flex-col gap-2 py-2 text-meta leading-relaxed text-muted-foreground">
                <p>拒止锚是无条件生效的强制机制，任何会话权限模式都不得绕过：</p>
                <ul className="list-disc space-y-1 pl-6">
                  <li>在指定目录中创建 <code className={codeCls}>.maxma_blocker</code> 标记文件（无扩展名），AI 的文件类工具调用指向该目录或其子目录时，会在执行前被拦下。</li>
                  <li>检查时会从目标路径逐级向上查找，一旦发现任何父目录包含 <code className={codeCls}>.maxma_blocker</code> 文件即强制阻断。</li>
                  <li>拦截只终止这一次工具调用并把原因回给模型，整轮对话不中断；模型可自行改道，其余操作照常。</li>
                  <li>附件上传与路径检查（<code className={codeCls}>check-path-blocked</code>）同样会标记被阻断的路径；路径含 NUL 字节或无法解析时按"存在拒止锚"处理（fail-closed）。</li>
                </ul>
                <p className="border-l-2 border-[var(--nd-rule-strong)] py-1 pl-3 font-mono text-micro">
                  除拒止锚外，文件访问的约束只剩会话权限模式的逐次确认（会话默认「每次确认」）；<code className={codeCls}>auto</code> 档不弹确认，此时拒止锚是仅存的文件拦截层。
                </p>
              </div>
            </details>

            {loading ? (
              <div className="border-y border-[var(--nd-rule)] py-6 font-mono text-micro text-muted-foreground" role="status">加载中…</div>
            ) : loadError ? (
              <div className="border-y border-[var(--nd-rule)] py-6">
                <p className="font-mono text-micro text-destructive">读取拒止锚失败：{loadError}</p>
                <Button variant="outline" size="sm" className="mt-2" onClick={() => void loadEntries()}>重试</Button>
              </div>
            ) : entries.length === 0 ? (
              <div className="border-y border-[var(--nd-rule)] py-8">
                <span className="nd-eyebrow">暂无拒止锚</span>
                <h3 className="nd-title-sm mt-1">还没有任何拒止锚</h3>
                <p className="mt-1.5 max-w-[64ch] text-meta leading-relaxed text-muted-foreground">
                  当前没有放置任何拒止锚，AI 的文件操作只受会话权限模式的逐次确认约束（会话默认「每次确认」，<code className={codeCls}>auto</code> 档不弹确认）。如果有不希望 AI 触及的敏感目录（财务 / 私人笔记 / 密钥），点击下方添加拒止锚，将目录强制阻断。
                </p>
                <Button className="mt-3" variant="outline" onClick={startAdd}>添加拒止锚</Button>
              </div>
            ) : (
              <div className="flex flex-col border-t border-[var(--nd-rule)]">
                {entries.map((entry, i) => (
                  <div key={i} className="flex items-center justify-between gap-4 border-b border-[var(--nd-rule)] py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="break-all font-mono text-micro text-foreground">{entry.path}</div>
                      {entry.description && <div className="mt-0.5 text-meta text-muted-foreground">{entry.description}</div>}
                    </div>
                    <Button variant="ghost" size="xs" className="text-destructive" onClick={() => confirmDelete(i)}>删除</Button>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="border-b border-[var(--nd-rule-strong)] pb-4">
              <span className="nd-eyebrow">新建拒止锚</span>
              <h2 className="nd-title">添加拒止锚</h2>
            </div>
            <div className="flex max-w-xl flex-col gap-3 border-y border-[var(--nd-rule)] py-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="blocker-path" className="font-mono text-micro text-muted-foreground">目录</label>
                <div className="flex items-end gap-2">
                  <Input id="blocker-path" className="font-mono" value={formPath} onChange={(e) => setFormPath(e.target.value)} placeholder="输入或选择目录路径" />
                  <Button variant="outline" onClick={pickDir}>选择目录</Button>
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="blocker-desc" className="font-mono text-micro text-muted-foreground">描述（可选）</label>
                <Input id="blocker-desc" value={formDesc} onChange={(e) => setFormDesc(e.target.value)} placeholder="用途说明" />
              </div>
              {formError && <div className="border-l-2 border-destructive py-1.5 pl-3 font-mono text-micro text-destructive">{formError}</div>}
              <div className="flex gap-2">
                <Button variant="ghost" onClick={cancelForm}>取消</Button>
                <Button disabled={saving || !formPath.trim()} onClick={handleSave}>
                  {saving ? '创建中…' : '创建拒止锚'}
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
