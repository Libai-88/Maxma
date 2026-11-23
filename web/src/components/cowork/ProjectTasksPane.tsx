import { CheckCircle2, AlertTriangle, Loader2 } from 'lucide-react'
import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { TaskListItem } from '@/components/cowork/taskUi'
import type { CoworkTask } from '@/types/cowork'

export function ProjectTasksPane({ tasks, selectedId, loading, onSelect, onNewTask, children }: {
  tasks: CoworkTask[]
  selectedId: string | null
  loading: boolean
  onSelect: (id: string) => void
  onNewTask: () => void
  children?: ReactNode
}) {
  return (
    <div className="grid min-h-0 grid-cols-1 md:grid-cols-[220px_minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)]">
      <aside className="flex min-h-0 flex-col border-b border-[var(--nd-rule)] md:border-b-0 md:border-r">
        <div className="flex shrink-0 items-center justify-between px-4 pb-2 pt-3">
          <span className="nd-eyebrow">项目任务</span>
          <span className="nd-count">{String(tasks.length).padStart(2, '0')}</span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
          {loading && tasks.length === 0 ? (
            <div className="flex items-center gap-2 px-4 py-6 font-mono text-micro text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              正在读取任务
            </div>
          ) : tasks.length === 0 ? (
            <div className="px-4 py-6 text-caption leading-relaxed text-muted-foreground">
              <p>这个项目还没有任务。</p>
              <Button className="mt-3" variant="outline" size="sm" onClick={onNewTask}>新建任务</Button>
            </div>
          ) : (
            <div>
              {tasks.map((task) => (
                <TaskListItem key={task.id} task={task} active={task.id === selectedId} onSelect={() => onSelect(task.id)} />
              ))}
            </div>
          )}
        </div>
      </aside>
      <div className="min-h-0">
        {selectedId ? children : (
          <div className="flex h-full min-h-[280px] flex-col justify-center px-6">
            <div className="flex items-center gap-3 border-b border-[var(--nd-rule)] pb-3">
              <CheckCircle2 className="size-4 text-muted-foreground/60" aria-hidden />
              <span className="nd-eyebrow">no selection</span>
            </div>
            <p className="nd-title-sm mt-4">选择一个任务</p>
            <p className="mt-2 max-w-sm text-caption leading-relaxed text-muted-foreground">
              任务完成后在这里验收；验收时可把摘要确认写进项目记忆。
            </p>
          </div>
        )}
      </div>
    </div>
  )
}

export function ProjectErrorBanner({ message }: { message: string }) {
  if (!message) return null
  return (
    <div className="mx-4 mt-3 flex items-start gap-2 border-l-2 border-destructive bg-destructive/[0.06] px-3 py-2.5 text-meta text-destructive">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  )
}
