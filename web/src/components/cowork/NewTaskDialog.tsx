import { useEffect, useRef, useState } from 'react'
import { FolderOpen, HardDrive, Loader2, Plus, ShieldCheck } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { MODE_LABELS, MODE_ORDER } from '@/hooks/useSessionPermissionMode'
import { useCoworkStore } from '@/stores/cowork'
import type { CoworkModelProfile, CoworkModelRouteSummary } from '@/types/cowork'

const PROFILE_OPTIONS: Array<{ value: CoworkModelProfile; label: string; detail: string }> = [
  { value: 'private', label: '隐私优先', detail: '只用本机模型；本机不可用就失败，不切换云端。' },
  { value: 'balanced', label: '平衡', detail: '优先本机；本机不可用且允许云端时才切换。' },
  { value: 'quality', label: '质量优先', detail: '优先云端；没有云端时回落本机。可能产生费用。' },
]

const TASK_TEMPLATES = [
  { label: '整理周报', title: '整理本周工作周报', objective: '读取工作区里的本周记录，整理成一份给老师看的周报，包含进展、问题与下周计划。' },
  { label: '论文摘要', title: '读论文并写摘要', objective: '阅读工作区里的论文，提取研究问题、方法、关键结果与局限，写成 800 字中文摘要，标注页码来源。' },
  { label: '表格汇总', title: '汇总实验数据表', objective: '读取工作区里的表格，合并同类记录，检查缺失值，输出一份带说明的汇总表。' },
]

function routeCostText(route: CoworkModelRouteSummary | null): string {
  if (!route) return ''
  if (route.location === 'local') return '本机模型 · 无 API 费用'
  if (route.cost.estimated_usd === null) return '云端模型 · 价格未知'
  return `云端模型 · 约 $${route.cost.estimated_usd.toFixed(4)}（估算）`
}

export function NewTaskDialog({ open, onOpenChange, projectId, projectTitle, projectRoots = [], projectDataPolicy = 'cloud' }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId?: string
  projectTitle?: string
  projectRoots?: string[]
  projectDataPolicy?: string
}) {
  const createTask = useCoworkStore((state) => state.createTask)
  const [title, setTitle] = useState('')
  const [objective, setObjective] = useState('')
  const [workspace, setWorkspace] = useState('')
  const [permission, setPermission] = useState('operate')
  const [profile, setProfile] = useState<CoworkModelProfile>('balanced')
  const [route, setRoute] = useState<CoworkModelRouteSummary | null>(null)
  const [routeError, setRouteError] = useState('')
  const [routeLoading, setRouteLoading] = useState(false)
  const [cloudConsent, setCloudConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const previewRequest = useRef(0)

  const effectivePolicy = projectDataPolicy === 'local_only' ? 'local_only' : 'cloud'
  const effectiveProfile: CoworkModelProfile = effectivePolicy === 'local_only' ? 'private' : profile

  useEffect(() => {
    if (!open || workspace) return
    const first = projectRoots[0]
    if (first) setWorkspace(first)
  }, [open, projectRoots, workspace])

  useEffect(() => {
    if (!open) return
    const requestId = ++previewRequest.current
    setRouteLoading(true)
    setRouteError('')
    const timer = setTimeout(() => {
      void api.previewCoworkModelRoute({
        project_id: projectId,
        data_policy: effectivePolicy,
        model_policy: { profile: effectiveProfile },
        prompt_chars: Math.max(200, title.length + objective.length),
      }).then((result) => {
        if (previewRequest.current !== requestId) return
        setRoute(result.route)
      }).catch((err) => {
        if (previewRequest.current !== requestId) return
        setRoute(null)
        setRouteError(err instanceof Error ? err.message : String(err))
      }).finally(() => {
        if (previewRequest.current === requestId) setRouteLoading(false)
      })
    }, 450)
    return () => { clearTimeout(timer); previewRequest.current += 1 }
  }, [open, projectId, effectivePolicy, effectiveProfile, title, objective])

  function reset(): void {
    setTitle('')
    setObjective('')
    setWorkspace('')
    setPermission('operate')
    setProfile('balanced')
    setRoute(null)
    setRouteError('')
    setCloudConsent(false)
    setBusy(false)
    setError('')
  }

  async function chooseFolder(): Promise<void> {
    setError('')
    try {
      const { path } = await api.selectFolder()
      if (path) setWorkspace(path)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function submit(): Promise<void> {
    if (!title.trim() || !objective.trim() || !workspace.trim() || busy) return
    if (effectivePolicy === 'cloud' && !cloudConsent) return
    setBusy(true)
    setError('')
    try {
      await createTask({
        title: title.trim(),
        objective: objective.trim(),
        workspace_root: workspace.trim(),
        permission_mode: permission,
        project_id: projectId,
        data_policy: effectivePolicy,
        model_policy: { profile: effectiveProfile },
      })
      reset()
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  function cancel() {
    if (busy) return
    reset()
    onOpenChange(false)
  }

  if (!open) return null
  return (
    <section
      aria-labelledby="new-task-title"
      className="mx-auto flex min-h-0 w-full max-w-[808px] flex-1 flex-col px-4 sm:px-6"
      onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) cancel() }}
    >
      <header className="shrink-0 border-b border-[var(--nd-rule)] py-4">
        <h1 id="new-task-title" className="nd-title-sm">新建任务</h1>
        {projectTitle && <p className="mt-1 truncate text-meta text-muted-foreground">项目 · {projectTitle}</p>}
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto scrollbar-thin px-1 py-4">
        <div className="flex flex-wrap items-center gap-2 text-meta">
          <span className="text-muted-foreground">模板</span>
          {TASK_TEMPLATES.map((template) => (
            <Button key={template.label} variant="ghost" size="sm" type="button"
              onClick={() => { setTitle(template.title); setObjective(template.objective) }}>{template.label}</Button>
          ))}
        </div>
        <label className="block">
          <span className="text-caption text-muted-foreground">标题</span>
          <Input
            className="mt-1.5"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="例如：整理本周实验记录"
            maxLength={200}
            autoFocus
          />
        </label>
        <label className="block">
          <span className="text-caption text-muted-foreground">目标</span>
          <Textarea
            className="mt-1.5 min-h-24"
            value={objective}
            onChange={(event) => setObjective(event.target.value)}
            placeholder="要完成什么、交付什么格式、有哪些约束"
          />
        </label>

        <div>
          <label htmlFor="task-workspace" className="text-caption text-muted-foreground">源工作区</label>
          <div className="mt-1.5 flex gap-2">
            <Input
              id="task-workspace" className="min-w-0 font-mono text-meta"
              value={workspace}
              onChange={(event) => setWorkspace(event.target.value)}
              placeholder="绝对路径，例如 D:\\项目\\资料"
            />
            <Button variant="outline" size="sm" type="button" onClick={() => void chooseFolder()}>
              <FolderOpen className="size-3.5" aria-hidden />
              选择
            </Button>
          </div>
          <p className="mt-1.5 text-caption text-muted-foreground">
            {projectTitle ? '必须位于项目的工作区根内；任务只能读取这里。' : '任务只能读取这里；不能直接改源文件。'}
          </p>
        </div>

        <label className="block">
          <span className="text-caption text-muted-foreground">权限</span>
          <select
            value={permission}
            onChange={(event) => setPermission(event.target.value)}
            className="mt-1.5 h-9 w-full border-0 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper-sunken)] px-0 text-ui text-foreground outline-none focus-visible:border-brand"
          >
            {MODE_ORDER.map((mode) => (
              <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>
            ))}
          </select>
        </label>

        <section className="border-t border-[var(--nd-rule-strong)] pt-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-center gap-2">
              {effectivePolicy === 'local_only' ? <HardDrive className="size-3.5 text-muted-foreground" aria-hidden /> : <ShieldCheck className="size-3.5 text-muted-foreground" aria-hidden />}
              <h3 className="nd-section-title">模型路由与数据边界</h3>
            </div>
            <span className="font-mono text-micro text-muted-foreground">
              {effectivePolicy === 'local_only' ? '仅本地 · 0 次云端请求' : '允许云端 · 发送前确认'}
            </span>
          </div>
          <div className="mt-3 grid gap-x-4 border-t border-[var(--nd-rule)] sm:grid-cols-3">
            {PROFILE_OPTIONS.map((option) => {
              const disabled = effectivePolicy === 'local_only' && option.value !== 'private'
              const active = effectiveProfile === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  disabled={disabled}
                  aria-pressed={active}
                  onClick={() => setProfile(option.value)}
                  className={[
                    'border-b border-[var(--nd-rule)] px-0 py-3 text-left transition-colors duration-fast ease-standard',
                    active ? 'border-t-2 border-t-brand' : 'border-t border-t-[var(--nd-rule)]',
                    disabled ? 'cursor-not-allowed opacity-45' : 'hover:text-brand',
                  ].join(' ')}
                >
                  <span className="block text-ui font-medium text-foreground">{option.label}</span>
                  <span className="mt-1 block text-caption leading-relaxed text-muted-foreground">{option.detail}</span>
                </button>
              )
            })}
          </div>
          <p className="mt-3 font-mono text-micro leading-relaxed text-muted-foreground" aria-live="polite">
            {routeLoading
              ? '正在检查可用模型…'
              : routeError
                ? `预检失败：${routeError}`
                : route
                  ? `${route.provider_label} · ${route.model} · ${routeCostText(route)}。${route.reason}`
                  : '还没有可用的模型渠道；创建后需要先配置模型。'}
          </p>
          {route?.fallback && (
            <p className="mt-1 font-mono text-micro text-muted-foreground">已回退：{route.fallback.from_model} → {route.model}（{route.fallback.reason}）</p>
          )}
          {effectivePolicy === 'cloud' && (
            <label className="mt-3 flex items-start gap-2 border-t border-[var(--nd-rule)] pt-3 text-meta text-foreground">
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0"
                checked={cloudConsent}
                onChange={(event) => setCloudConsent(event.target.checked)}
              />
              我确认此任务的资料可能发送到云端模型。
            </label>
          )}
        </section>
      </div>

      {error && (
        <p role="alert" className="max-h-20 overflow-auto border-l-2 border-destructive pl-3 text-meta leading-relaxed text-destructive">
          {error}
        </p>
      )}

      <footer className="flex shrink-0 justify-end gap-2 border-t border-[var(--nd-rule)] py-3">
        <Button variant="ghost" disabled={busy} onClick={cancel}>取消</Button>
        <Button
          disabled={busy || !title.trim() || !objective.trim() || !workspace.trim() || (effectivePolicy === 'cloud' && !cloudConsent)}
          onClick={() => void submit()}
        >
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />}
          创建任务
        </Button>
      </footer>
    </section>
  )
}
