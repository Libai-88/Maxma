import { Clock3, FolderKanban, ListChecks, Plus, ShieldCheck } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { CoworkProject, CoworkTask } from '@/types/cowork'

export function CoworkProjectsRail({ projects, tasks, projectId, onSelectProject, onSelectAll, onCreateProject, onOpenActivity, activityCount, onOpenApprovals, approvalCount, loading }: {
  projects: CoworkProject[]
  tasks: CoworkTask[]
  projectId: string | null
  onSelectProject: (id: string) => void
  onSelectAll: () => void
  onCreateProject: () => void
  onOpenActivity: () => void
  activityCount: number
  onOpenApprovals: () => void
  approvalCount: number
  loading: boolean
}) {
  return (
    <aside className="hidden min-h-0 flex-col border-b border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] xl:flex xl:border-b-0 xl:border-r">
      <div className="flex shrink-0 items-center justify-between px-4 pb-2 pt-3">
        <span className="nd-eyebrow">项目索引</span>
        <Button variant="ghost" size="icon-xs" aria-label="新建项目" onClick={onCreateProject}>
          <Plus className="size-3.5" aria-hidden />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <button
          type="button"
          aria-current={projectId === null ? 'true' : undefined}
          onClick={onSelectAll}
          className="nd-row flex w-full items-center gap-2.5 px-4 py-3"
        >
          <ListChecks className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-ui">全部任务</span>
          <span className="font-mono text-micro text-muted-foreground">{tasks.length}</span>
        </button>

        {projects.length === 0 && !loading ? (
          <p className="px-4 py-4 text-caption leading-relaxed text-muted-foreground">先建个项目吧，相关的资料、任务和定时安排都能放在一起。</p>
        ) : (
          <div>
            {projects.map((project) => {
              const count = tasks.filter((task) => task.project_id === project.id).length
              return (
                <button
                  key={project.id}
                  type="button"
                  aria-current={projectId === project.id ? 'true' : undefined}
                  onClick={() => onSelectProject(project.id)}
                  className="nd-row flex w-full items-start gap-2.5 px-4 py-3"
                >
                  <FolderKanban className={cn('mt-0.5 size-3.5 shrink-0', projectId === project.id ? 'text-[var(--clash,var(--brand))]' : 'text-muted-foreground')} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className={cn('block truncate text-ui', projectId === project.id ? 'font-medium text-foreground' : 'text-foreground/85')}>
                      {project.title}
                    </span>
                    <span className="mt-1 block truncate font-mono text-micro text-muted-foreground">
                      {count} 个任务
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>
      <div className="shrink-0 border-t border-[var(--nd-rule-strong)] py-1.5">
        <button
          type="button"
          onClick={onOpenApprovals}
          className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-ui text-muted-foreground transition-colors duration-fast ease-standard hover:bg-foreground/[0.05] hover:text-foreground"
        >
          <ShieldCheck className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">审批中心</span>
          {approvalCount > 0 && (
            <span className="font-mono text-micro text-link">{Math.min(approvalCount, 99)}</span>
          )}
        </button>
        <button
          type="button"
          onClick={onOpenActivity}
          className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-ui text-muted-foreground transition-colors duration-fast ease-standard hover:bg-foreground/[0.05] hover:text-foreground"
        >
          <Clock3 className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">活动中心</span>
          {activityCount > 0 && (
            <span className="font-mono text-micro text-muted-foreground">{Math.min(activityCount, 99)}</span>
          )}
        </button>
      </div>
    </aside>
  )
}
