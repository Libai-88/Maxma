/**
 * 任务与决策中心的创作进度卡：展示演示/画布阶段与可复用经验。
 *
 * 经验先记在当前文档的 runbook 中，只有用户点击确认后才写入人格层长期记忆。
 */
import { useState } from 'react'
import { BookmarkPlus, Frame, Presentation } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { runbookStageHint, runbookStageLabel } from '@/lib/taskCenter'
import { saveExperienceMemories } from '@/lib/memoryLoop'
import { toErrorMessage } from '@/utils/error'
import type { TaskRunbookEntry } from '@/stores/taskRunbooks'

export function TaskRunbookCard({
  entry,
  onOpen,
}: {
  entry: TaskRunbookEntry
  onOpen: (surface: TaskRunbookEntry['surface']) => void
}) {
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const Icon = entry.surface === 'deck' ? Presentation : Frame
  const stageLabel = runbookStageLabel(entry.summary.stage)
  const hint = runbookStageHint(entry.summary, entry.surface)
  const lessons = entry.summary.lessons

  async function saveLessons() {
    if (saving || lessons.length === 0) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const result = await saveExperienceMemories(entry.surface, entry.title, lessons)
      setNotice(result.added > 0
        ? `已存入 ${result.added} 条，下次制作会自动带入`
        : '这些经验已存在于记忆中')
    } catch (reason) {
      setError(`保存失败：${toErrorMessage(reason)}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="rounded-xl border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-3"
      data-task-runbook={entry.surface}
      data-runbook-stage={entry.summary.stage}
    >
      <div className="flex items-center gap-1.5">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-caption font-medium text-foreground" title={entry.title}>{entry.title}</span>
        <span className="shrink-0 text-micro text-muted-foreground">{entry.surface === 'deck' ? '演示' : '画布'}</span>
        <Button variant="ghost" size="xs" onClick={() => onOpen(entry.surface)}>打开</Button>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-micro text-muted-foreground">
        <span className="font-medium text-foreground">{stageLabel}</span>
        <span aria-hidden="true">·</span>
        <span>{hint}</span>
      </div>
      {lessons.length > 0 && (
        <div className="mt-2 border-t border-[var(--nd-rule)] pt-2" data-runbook-lessons>
          <div className="flex items-center justify-between gap-2">
            <span className="text-micro text-muted-foreground">可复用经验（{lessons.length}）</span>
            <Button variant="ghost" size="xs" disabled={saving} onClick={() => void saveLessons()}>
              <BookmarkPlus className="size-3.5" aria-hidden="true" />
              {saving ? '保存中…' : '存入记忆'}
            </Button>
          </div>
          <ul className="mt-1.5 flex flex-col gap-1">
            {lessons.map((lesson, index) => (
              <li key={`${index}-${lesson}`} className="text-micro leading-relaxed text-foreground">
                · {lesson}
              </li>
            ))}
          </ul>
          {notice && <p className="mt-1.5 text-micro text-muted-foreground" role="status">{notice}</p>}
          {error && <p className="mt-1.5 text-micro text-destructive" role="alert">{error}</p>}
        </div>
      )}
    </div>
  )
}
