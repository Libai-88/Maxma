/**
 * 任务与决策中心的创作进度卡：展示演示/画布阶段与可复用经验。
 *
 * 经验先记在当前文档的 runbook 中，只有用户点击确认后才写入人格层长期记忆。
 */
import { useState } from 'react'
import { BookmarkPlus, Frame, Presentation } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { deliverMaterial } from '@/lib/materialActions'
import { runbookStageHint, runbookStageLabel } from '@/lib/taskCenter'
import {
  EXPERIENCE_MEMORY_CATEGORIES,
  saveExperienceMemories,
  type ExperienceMemoryCategory,
} from '@/lib/memoryLoop'
import { useSessionStore } from '@/stores/session'
import { toErrorMessage } from '@/utils/error'
import type { TaskRunbookEntry } from '@/stores/taskRunbooks'

export function TaskRunbookCard({
  entry,
  receiptSummary,
  onOpen,
}: {
  entry: TaskRunbookEntry
  receiptSummary: string
  onOpen: (surface: TaskRunbookEntry['surface']) => void
}) {
  const [saving, setSaving] = useState(false)
  const [memoryCategory, setMemoryCategory] = useState<ExperienceMemoryCategory>('工作流经验')
  const [materialBusy, setMaterialBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const Icon = entry.surface === 'deck' ? Presentation : Frame
  const stageLabel = runbookStageLabel(entry.summary.stage)
  const hint = runbookStageHint(entry.summary, entry.surface)
  const lessons = entry.summary.lessons
  const materialIds = entry.summary.researchMaterialIds ?? []
  const researchRecords = entry.summary.researchRecords ?? []
  const researchIds = entry.summary.researchIds ?? []
  const runIds = entry.summary.runIds ?? []

  async function reuseMaterial(materialId: string) {
    if (materialBusy) return
    const currentSession = useSessionStore.getState().sessionId
    if (!currentSession || currentSession !== entry.sessionKey) {
      setError('请先切换到该材料所属的会话')
      return
    }
    setMaterialBusy(materialId)
    setError('')
    setNotice('')
    try {
      const material = (await api.getMaterial(currentSession, materialId)).material
      await deliverMaterial(material, entry.surface, currentSession, () => useSessionStore.getState().sessionId === currentSession)
      setNotice(`已复用材料 ${materialId.slice(0, 10)}…`)
    } catch (reason) {
      setError(`材料复用失败：${toErrorMessage(reason)}`)
    } finally {
      setMaterialBusy('')
    }
  }

  async function saveLessons() {
    if (saving || lessons.length === 0) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const result = await saveExperienceMemories(entry.surface, entry.title, lessons, memoryCategory)
      const changes = [
        result.added > 0 ? `新增 ${result.added} 条` : '',
        result.updated > 0 ? `更新 ${result.updated} 条` : '',
      ].filter(Boolean).join('，')
      setNotice(changes ? `${changes}，下次制作会自动带入` : '这些经验已存在于记忆中')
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
        <Button variant="ghost" size="xs" onClick={() => onOpen(entry.surface)}>打开</Button>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-micro text-muted-foreground">
        <span className="font-medium text-foreground">{stageLabel}</span>
        <span aria-hidden="true">·</span>
        <span>{hint}</span>
      </div>
      {receiptSummary && <p className="mt-1 font-mono text-micro text-muted-foreground" data-run-receipt>{receiptSummary}</p>}
      <div className="mt-1 text-micro text-muted-foreground">
        {entry.summary.stage !== 'research' && entry.summary.researchCount > 0 ? `研究 ${entry.summary.researchCount} 条` : ''}
        {entry.summary.stage !== 'research' && entry.summary.researchCount > 0 && (materialIds.length > 0 || entry.summary.planCount > 0) ? ' · ' : ''}
        {materialIds.length > 0 ? `引用材料 ${materialIds.length} 份` : ''}
        {materialIds.length > 0 && entry.summary.planCount > 0 ? ' · ' : ''}
        {entry.summary.planCount > 0 ? `大纲 ${entry.summary.planCount} 页` : ''}
      </div>
      {(researchIds.length > 0 || runIds.length > 0) && (
        <div className="mt-1 flex flex-col gap-0.5 font-mono text-micro text-muted-foreground" data-research-identifiers>
          {researchIds.length > 0 && <span title={researchIds.join('、')}>researchId · {researchIds.slice(-3).join('、')}</span>}
          {runIds.length > 0 && <span title={runIds.join('、')}>runId · {runIds.slice(-3).join('、')}</span>}
        </div>
      )}
      {(researchRecords.length > 0 || materialIds.length > 0) && (
        <details className="mt-2 rounded-md border border-[var(--nd-rule)] bg-background/50 px-2 py-1.5" data-runbook-research>
          <summary className="cursor-pointer text-micro font-medium text-foreground">
            研究记录 · {researchRecords.length || entry.summary.researchCount} 条 · 材料 {materialIds.length} 份
          </summary>
          {researchRecords.length > 0 && (
            <ul className="mt-2 flex flex-col gap-1.5">
              {researchRecords.map((record, index) => (
                <li key={`${record.source}-${index}`} className="text-micro leading-relaxed text-muted-foreground">
                  <span className="text-foreground">{record.finding}</span>
                  {record.source && <span className="mt-0.5 block truncate" title={record.source}>来源：{record.source}</span>}
                </li>
              ))}
            </ul>
          )}
          {materialIds.length > 0 && (
            <div className="mt-2 border-t border-[var(--nd-rule)] pt-2">
              <div className="mb-1 text-micro text-muted-foreground">researchMaterialIds · 点击复用</div>
              <div className="flex flex-col gap-1">
                {materialIds.slice(0, 12).map((materialId) => (
                  <div key={materialId} className="flex min-w-0 items-center gap-1.5">
                    <code className="min-w-0 flex-1 truncate text-micro text-muted-foreground" title={materialId}>{materialId}</code>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={Boolean(materialBusy)}
                      onClick={() => void reuseMaterial(materialId)}
                    >
                      {materialBusy === materialId ? '读取中…' : '复用'}
                    </Button>
                  </div>
                ))}
                {materialIds.length > 12 && <span className="text-micro text-muted-foreground">其余 {materialIds.length - 12} 份资料可在「资料」面板查看</span>}
              </div>
            </div>
          )}
        </details>
      )}
      {(notice || error) && <p className="mt-1.5 text-micro text-muted-foreground" role={error ? 'alert' : 'status'}>{error || notice}</p>}
      {lessons.length > 0 && (
        <div className="mt-2 border-t border-[var(--nd-rule)] pt-2" data-runbook-lessons>
          <div className="flex items-center justify-between gap-2">
            <span className="text-micro text-muted-foreground">可复用经验（{lessons.length}）</span>
            <div className="flex items-center gap-1.5">
              <select
                value={memoryCategory}
                disabled={saving}
                onChange={(event) => setMemoryCategory(event.target.value as ExperienceMemoryCategory)}
                className="h-6 rounded-md border border-[var(--nd-rule)] bg-background px-2 text-micro text-muted-foreground outline-none"
                aria-label="经验分类"
              >
                {EXPERIENCE_MEMORY_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
              </select>
              <Button variant="ghost" size="xs" disabled={saving} onClick={() => void saveLessons()}>
                <BookmarkPlus className="size-3.5" aria-hidden="true" />
                {saving ? '保存中…' : '确认存入'}
              </Button>
            </div>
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
