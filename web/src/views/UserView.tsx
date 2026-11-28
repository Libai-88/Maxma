import { useEffect, useRef, useState } from 'react'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Markdown } from '@/components/common/Markdown'
import { showToast } from '@/lib/toast'
import { Disclosure, PageFrame, PageHeader, PageSection } from '@/components/layout/PageFrame'

const USER_TEMPLATES = [
  {
    label: '通用用户档案',
    content: `# 关于我

- 称呼：你的称呼
- 身份：学生 / 上班族 / 开发者 / 自由职业者

## 偏好
- 回答风格：直接简洁 / 详细讲解 / 启发引导
- 语言：中文为主，关键术语可用英文
- 代码风格：注释完整、变量名清晰

## 我正在做的事
- （简述你的工作 / 学习 / 兴趣方向）

## 不要做
- 不要给我鸡汤
- 不要假设我用某个操作系统
`,
  },
  {
    label: '开发者档案',
    content: `# 关于我

- 称呼：你的称呼
- 身份：后端开发者，主用 Python / Go
- 工作环境：Windows + VS Code

## 偏好
- 回答要可直接运行的代码，不要省略 import
- 优先使用标准库，避免引入新依赖
- 给出代码前后简单解释思路

## 当前关注
- 分布式系统 / 数据库 / 性能优化

## 不要做
- 不要给我讲课式的长篇大论
- 不要假设我用 macOS
`,
  },
]

/** 用户档案（USER.md）：AI 每次对话自动读取，用来理解你是谁、偏好什么。 */
export default function UserView() {
  const [content, setContent] = useState('')
  const [saved, setSaved] = useState('')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const editorRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    void api.getPersona('user')
      .then((res) => { setContent(res.content ?? ''); setSaved(res.content ?? '') })
      .catch((e) => showToast('加载失败: ' + (e instanceof Error ? e.message : String(e)), 'error'))
      .finally(() => setLoading(false))
  }, [])

  const save = async () => {
    setSaving(true)
    try {
      await api.updatePersona('user', content)
      setSaved(content)
      showToast('已保存')
    } catch (e) {
      showToast('保存失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { setSaving(false) }
  }

  return (
    <PageFrame width="reading">
      <PageHeader
        eyebrow="profile / user"
        title="用户"
        description="AI 每次对话都会先读这份档案：写清你是谁、在意什么，回答就更贴你。不知道写什么可以先留空，它会从聊天里慢慢了解你。"
        actions={
          <>
            {USER_TEMPLATES.map((t) => (
              <Button key={t.label} variant="outline" size="xs" onClick={() => { setContent(t.content); editorRef.current?.focus() }}>{t.label}</Button>
            ))}
          </>
        }
      />

      <PageSection
        title="档案内容"
        description="建议写称呼 / 身份、偏好、正在做的事与禁忌；用 Markdown 书写，修改后记得保存。"
        actions={<span className="nd-meta">{content === saved ? '与已保存版本一致' : '有未保存的修改'}</span>}
      >
        {loading ? (
          <div className="py-16 font-mono text-micro text-muted-foreground">加载中…</div>
        ) : (
          <>
            <textarea
              ref={editorRef}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={20}
              placeholder="编辑用户描述…"
              className="min-h-[420px] w-full rounded-md border border-[var(--nd-rule)] bg-[var(--nd-paper)] px-4 py-3 font-mono text-meta leading-relaxed outline-none focus:border-brand"
              aria-label="用户档案编辑器"
            />
            <div className="mt-3 flex items-center justify-between gap-3">
              <p className="font-mono text-micro text-muted-foreground">{content === saved ? '保存后会在下一次对话生效' : '有未保存的修改'}</p>
              <Button size="sm" disabled={saving || content === saved} onClick={() => void save()}>
                {saving ? '保存中…' : '保存'}
              </Button>
            </div>
            {content && (
              <Disclosure title="预览渲染效果" summary="按 Markdown 解析；只预览，不保存" className="mt-4">
                <div className="border-y border-[var(--nd-rule)] py-3">
                  <Markdown content={content} />
                </div>
              </Disclosure>
            )}
          </>
        )}
      </PageSection>
    </PageFrame>
  )
}
