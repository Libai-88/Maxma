import { useState, type ReactNode } from 'react'
import { Bell, BellOff, Loader2, Plus, RefreshCw, X } from 'lucide-react'

import { parseRoots } from '@/components/cowork/taskUi'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { ProjectAssetsPane } from '@/components/cowork/ProjectAssetsPane'
import { ProjectSchedulesPane } from '@/components/cowork/ProjectSchedulesPane'
import { ProjectSettingsPane } from '@/components/cowork/ProjectSettingsPane'
import type { CoworkProject, CoworkTask } from '@/types/cowork'

export type ProjectTab = 'tasks' | 'assets' | 'schedules' | 'settings'

const TAB_LABELS: Record<ProjectTab, string> = {
  tasks: '任务',
  assets: '资产',
  schedules: '定时',
  settings: '设置',
}

export function ProjectNotice({ message, onClose }: { message: string; onClose: () => void }) {
  if (!message) return null
  return (
    <div className="mx-4 mt-3 flex items-center justify-between gap-2 border-l-2 border-success bg-success/[0.06] px-3 py-2 font-mono text-micro text-success">
      <span>{message}</span>
      <Button variant="ghost" size="icon-xs" aria-label="关闭提示" onClick={onClose}>
        <X className="size-3.5" aria-hidden />
      </Button>
    </div>
  )
}

export function ProjectWorkspace({ project, tasks, tab, onTabChange, onProjectUpdated, onNewTask, notifyOn, onToggleNotify, notice, onNoticeClose, navigation, children }: {
  project: CoworkProject
  tasks: CoworkTask[]
  tab: ProjectTab
  onTabChange: (tab: ProjectTab) => void
  onProjectUpdated: (project: CoworkProject) => void
  onNewTask: () => void
  notifyOn: boolean
  onToggleNotify: () => void
  notice: string
  onNoticeClose: () => void
  navigation?: ReactNode
  children: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [noticeMessage, setNoticeMessage] = useState('')
  const roots = parseRoots(project.workspace_roots_json)
  const shownNotice = noticeMessage || notice

  async function refresh(): Promise<void> {
    setBusy(true)
    try {
      const detail = await api.getCoworkProject(project.id)
      onProjectUpdated(detail.project)
    } catch {
      // 刷新失败保留旧项目；用户仍可继续操作。
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="shrink-0 border-b border-[var(--nd-rule-strong)] px-5 pb-2 pt-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="nd-eyebrow hidden xl:inline">项目</span>
              <span className="hidden h-px w-6 bg-[var(--nd-rule-strong)] xl:block" aria-hidden />
              {navigation ? <span className="min-w-0 xl:hidden">{navigation}</span> : null}
              <span className="hidden font-mono text-micro text-muted-foreground xl:inline">项目</span>
            </div>
            <h1 className="nd-title-sm mt-1.5 truncate text-foreground">{project.title}</h1>
            <p className="mt-1.5 line-clamp-2 max-w-[68ch] text-meta leading-relaxed text-muted-foreground">
              {project.instructions.trim() || '还没有项目指令；在设置里补上引用与交付约束。'}
            </p>
            <p className="mt-2 font-mono text-micro text-muted-foreground">
              {roots.length > 0 ? `${roots.length} 个工作区根` : '未绑定工作区根'} · {project.data_policy === 'cloud' ? '允许云端模型（发送前确认）' : '仅本地模型 · 0 云端请求'}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon-sm" aria-label={notifyOn ? '关闭桌面通知' : '开启桌面通知'} title={notifyOn ? '桌面通知已开启' : '桌面通知已关闭'} onClick={onToggleNotify}>
              {notifyOn ? <Bell className="size-4" aria-hidden /> : <BellOff className="size-4 text-muted-foreground" aria-hidden />}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void refresh()} disabled={busy}>
              {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
              刷新
            </Button>
            <Button size="sm" data-cowork-new-task onClick={onNewTask}>
              <Plus className="size-3.5" aria-hidden />
              新建任务
            </Button>
          </div>
        </div>
        <div
          role="tablist"
          aria-label="项目视图"
          className="mt-4 flex gap-5 border-b border-[var(--nd-rule)]"
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
            const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
            const index = tabs.indexOf(document.activeElement as HTMLButtonElement)
            if (index < 0) return
            event.preventDefault()
            const next = event.key === 'Home' ? 0
              : event.key === 'End' ? tabs.length - 1
                : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
            const target = tabs[next]
            target?.focus()
            const value = target?.dataset.tab as ProjectTab | undefined
            if (value) onTabChange(value)
          }}
        >
          {(Object.keys(TAB_LABELS) as ProjectTab[]).map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              id={`project-tab-${item}`}
              data-tab={item}
              aria-selected={tab === item}
              aria-controls="project-panel"
              tabIndex={tab === item ? 0 : -1}
              onClick={() => onTabChange(item)}
              className={cn(
                '-mb-px border-b-2 px-0 pb-2 pt-1 text-ui transition-colors',
                tab === item
                  ? 'border-brand text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              {TAB_LABELS[item]}
            </button>
          ))}
        </div>
      </header>
      <div
        id="project-panel"
        role="tabpanel"
        aria-labelledby={`project-tab-${tab}`}
        className="min-h-0 flex-1 overflow-y-auto scrollbar-thin"
      >
        <ProjectNotice message={shownNotice} onClose={() => { setNoticeMessage(''); onNoticeClose() }} />
        {tab === 'tasks' ? children : null}
        {tab === 'assets' ? <ProjectAssetsPane projectId={project.id} tasks={tasks} onNotice={setNoticeMessage} /> : null}
        {tab === 'schedules' ? <ProjectSchedulesPane projectId={project.id} tasks={tasks} onNotice={setNoticeMessage} /> : null}
        {tab === 'settings' ? <ProjectSettingsPane project={project} onProjectUpdated={onProjectUpdated} onNotice={setNoticeMessage} /> : null}
      </div>
    </div>
  )
}
