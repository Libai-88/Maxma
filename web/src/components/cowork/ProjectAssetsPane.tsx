import { useEffect, useState } from 'react'
import { FileText, FolderOpen, Loader2, Plus, Trash2 } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { baseName, formatBytes } from '@/components/cowork/taskUi'
import type { CoworkProjectAsset, CoworkTask } from '@/types/cowork'

function assetIcon(asset: CoworkProjectAsset) {
  const ext = baseName(asset.path).split('.').pop()?.toLowerCase() ?? ''
  if (['pdf', 'docx', 'doc', 'md', 'txt'].includes(ext)) {
    return <FileText className="size-4 text-muted-foreground" aria-hidden />
  }
  return <FolderOpen className="size-4 text-muted-foreground" aria-hidden />
}

export function ProjectAssetsPane({ projectId, tasks, onNotice }: {
  projectId: string
  tasks: CoworkTask[]
  onNotice: (message: string) => void
}) {
  const [assets, setAssets] = useState<CoworkProjectAsset[]>([])
  const [loading, setLoading] = useState(false)
  const [adding, setAdding] = useState(false)
  const [taskId, setTaskId] = useState('')
  const [error, setError] = useState('')

  async function load(): Promise<void> {
    setLoading(true)
    try {
      const detail = await api.getCoworkProject(projectId)
      setAssets(detail.assets)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setAssets([])
    setTaskId('')
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  async function chooseFile(): Promise<void> {
    setAdding(true)
    setError('')
    try {
      const { path } = await api.selectFile('file')
      if (!path) return
      await api.addCoworkProjectAsset(projectId, { path })
      onNotice('资产已加入项目。')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setAdding(false)
    }
  }

  async function remove(asset: CoworkProjectAsset): Promise<void> {
    try {
      await api.removeCoworkProjectAsset(projectId, asset.id)
      onNotice(`已移除引用：${asset.label}`)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function attach(asset: CoworkProjectAsset): Promise<void> {
    const target = taskId || tasks.find((task) => task.status === 'draft')?.id
    if (!target) {
      setError('先建一个待启动任务，再挂资产。')
      return
    }
    try {
      await api.attachCoworkProjectAsset(projectId, asset.id, target)
      onNotice(`已加入任务输入：${asset.label}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--nd-rule-strong)] pb-2">
        <div>
          <span className="nd-eyebrow">assets / references</span>
          <h2 className="nd-section-title mt-0.5">项目资产</h2>
          <p className="text-meta text-muted-foreground">只存引用与索引，源文件仍在原工作区；不会复制。</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void chooseFile()} disabled={adding}>
          {adding ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Plus className="size-3.5" aria-hidden />}
          添加文件
        </Button>
      </div>

      {tasks.some((task) => task.status === 'draft') && (
        <div className="flex items-center gap-2 border-y border-[var(--nd-rule)] py-2">
          <span className="font-mono text-micro text-muted-foreground">加入任务</span>
          <select
            value={taskId}
            onChange={(event) => setTaskId(event.target.value)}
            className="h-8 min-w-0 flex-1 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 font-mono text-micro text-foreground"
          >
            <option value="">默认第一个待启动任务</option>
            {tasks.filter((task) => task.status === 'draft').map((task) => (
              <option key={task.id} value={task.id}>{task.title}</option>
            ))}
          </select>
        </div>
      )}

      {error && <p className="border-l-2 border-destructive py-1.5 pl-3 font-mono text-micro text-destructive">{error}</p>}
      {loading && assets.length === 0 ? (
        <div className="flex items-center gap-2 py-6 font-mono text-micro text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          正在读取资产
        </div>
      ) : assets.length === 0 ? (
        <div className="border-y border-[var(--nd-rule)] py-8 text-meta text-muted-foreground">
          还没有资产。添加工作区里的文件，或让任务生成产物后再引用。
        </div>
      ) : (
        <ul className="border-t border-[var(--nd-rule)]">
          {assets.map((asset) => (
            <li key={asset.id} className="flex flex-wrap items-center gap-3 border-b border-[var(--nd-rule)] py-2.5">
              <div className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">{assetIcon(asset)}</div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-ui font-medium text-foreground">{asset.label}</p>
                <p className="truncate font-mono text-micro text-muted-foreground" title={asset.path}>{asset.path}</p>
              </div>
              <span className="font-mono text-micro text-muted-foreground">
                {asset.source === 'project' ? '项目产物' : '工作区引用'}
              </span>
              <span className="font-mono text-micro text-muted-foreground">{formatBytes(asset.size_bytes)}</span>
              <div className="flex items-center gap-0.5">
                <Button variant="ghost" size="xs" onClick={() => {
                  if (!window.maxmaDesktop?.openPath) {
                    setError('打开本地文件需要桌面应用。')
                    return
                  }
                  void window.maxmaDesktop.openPath(asset.path).catch((err) => setError(err instanceof Error ? err.message : String(err)))
                }}>
                  打开
                </Button>
                <Button variant="ghost" size="xs" onClick={() => void attach(asset)}>加入任务</Button>
                <Button variant="ghost" size="icon-sm" aria-label={`移除 ${asset.label}`} onClick={() => void remove(asset)}>
                  <Trash2 className="size-3.5" aria-hidden />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
