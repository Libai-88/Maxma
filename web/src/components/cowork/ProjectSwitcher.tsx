import { useState } from 'react'
import { ChevronDown, Clock3, FolderKanban, ListChecks, Plus, ShieldCheck } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import type { CoworkProject, CoworkTask } from '@/types/cowork'

/**
 * Compact project index for widths where the 220px rail would leave the
 * task file too little paper to read. It is an index, not a dashboard: the
 * trigger states the current box, the popover lists the rest.
 */
export function ProjectSwitcher({ projects, tasks, projectId, onSelectProject, onSelectAll, onCreateProject, onOpenActivity, activityCount, onOpenApprovals, approvalCount }: {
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
}) {
  const [open, setOpen] = useState(false)
  const current = projectId ? projects.find((project) => project.id === projectId) : null
  const choose = (action: () => void) => {
    action()
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className="flex h-8 max-w-full items-center gap-2 border border-[var(--nd-rule)] bg-[var(--nd-paper)] px-2.5 text-left text-ui text-foreground outline-none transition-colors duration-fast ease-standard hover:border-[var(--nd-rule-strong)] focus-visible:border-brand"
        aria-label={current ? `切换项目，当前 ${current.title}` : '切换项目，当前全部任务'}
      >
        {current ? <FolderKanban className="size-3.5 shrink-0 text-brand" aria-hidden /> : <ListChecks className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="min-w-0 max-w-40 truncate">{current?.title ?? '全部任务'}</span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 gap-0 p-0">
        <div className="border-b border-[var(--nd-rule)] px-3 py-2">
          <span className="nd-eyebrow">projects / {projects.length}</span>
        </div>
        <div className="max-h-72 overflow-y-auto scrollbar-thin">
          <button
            type="button"
            aria-current={projectId === null ? 'true' : undefined}
            data-selected={projectId === null ? 'true' : undefined}
            onClick={() => choose(onSelectAll)}
            className="nd-row flex w-full items-center gap-2.5 px-3 py-2.5"
          >
            <ListChecks className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-left text-ui">全部任务</span>
            <span className="font-mono text-micro text-muted-foreground">{tasks.length}</span>
          </button>
          {projects.map((project) => {
            const count = tasks.filter((task) => task.project_id === project.id).length
            return (
              <button
                key={project.id}
                type="button"
                aria-current={projectId === project.id ? 'true' : undefined}
                data-selected={projectId === project.id ? 'true' : undefined}
                onClick={() => choose(() => onSelectProject(project.id))}
                className="nd-row flex w-full items-center gap-2.5 px-3 py-2.5"
              >
                <FolderKanban className={cn('size-3.5 shrink-0', projectId === project.id ? 'text-[var(--clash,var(--brand))]' : 'text-muted-foreground')} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-left text-ui">{project.title}</span>
                  <span className="mt-0.5 block text-left font-mono text-micro text-muted-foreground">{count} 个任务</span>
                </span>
              </button>
            )
          })}
        </div>
        <div className="border-t border-[var(--nd-rule-strong)] py-1.5">
          <button
            type="button"
            onClick={() => choose(onOpenApprovals)}
            className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-ui text-muted-foreground transition-colors duration-fast ease-standard hover:bg-foreground/[0.04] hover:text-foreground"
          >
            <ShieldCheck className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">审批中心</span>
            {approvalCount > 0 && <span className="font-mono text-micro text-primary">{Math.min(approvalCount, 99)}</span>}
          </button>
          <button
            type="button"
            onClick={() => choose(onOpenActivity)}
            className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-ui text-muted-foreground transition-colors duration-fast ease-standard hover:bg-foreground/[0.04] hover:text-foreground"
          >
            <Clock3 className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">活动中心</span>
            {activityCount > 0 && <span className="font-mono text-micro text-muted-foreground">{Math.min(activityCount, 99)}</span>}
          </button>
        </div>
        <div className="border-t border-[var(--nd-rule)] p-2">
          <Button variant="ghost" size="sm" className="w-full justify-start" onClick={() => choose(onCreateProject)}>
            <Plus className="size-3.5" aria-hidden />
            新建项目
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
