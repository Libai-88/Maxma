/**
 * 文件面板的索引构建与文档检索任务。
 * 从 FilesPane 抽出，避免面板文件继续膨胀；调用方负责生命周期与状态提示。
 */

import { api } from '@/api'
import type { DocSearchHit } from '@/types/workspace'

interface IndexTaskContext {
  rootId: string
  epoch: number
  getEpoch: () => number
  notify: (message: string, ms?: number) => void
  setError: (message: string) => void
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function buildWorkspaceCodeIndex({
  rootId,
  epoch,
  getEpoch,
  notify,
  setError,
  setIndexing,
}: IndexTaskContext & { setIndexing: (value: boolean) => void }): Promise<void> {
  setIndexing(true)
  setError('')
  try {
    await api.codeIndexBuild(rootId, true)
    for (let attempt = 0; attempt < 80; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      if (epoch !== getEpoch()) return
      const result = await api.codeIndexStatus()
      if (epoch !== getEpoch()) return
      const row = result.roots.find((candidate) => candidate.root_id === rootId)
      if (row?.status === 'error') throw new Error(row.error ?? '代码索引失败')
      if (row?.status === 'ready') {
        notify(`代码索引就绪：${row.fileCount} 个文件`, 3000)
        return
      }
    }
    throw new Error('代码索引仍在后台进行，可稍后重试或查看服务日志')
  } catch (error) {
    if (epoch === getEpoch()) setError(errorText(error))
  } finally {
    if (epoch === getEpoch()) setIndexing(false)
  }
}

export async function buildWorkspaceDocIndex({
  rootId,
  epoch,
  getEpoch,
  notify,
  setError,
  setDocIndexing,
  setDocStatus,
}: IndexTaskContext & {
  setDocIndexing: (value: boolean) => void
  setDocStatus: (status: import('@/types/workspace').DocIndexRootStatus | null) => void
}): Promise<void> {
  setDocIndexing(true)
  setError('')
  try {
    await api.docIndexBuild(rootId, true)
    for (let attempt = 0; attempt < 120; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      if (epoch !== getEpoch()) return
      const result = await api.docIndexStatus(rootId)
      if (epoch !== getEpoch()) return
      const row = result.roots[0]
      if (!row) throw new Error('文档索引状态不可用')
      setDocStatus(row)
      if (row.status === 'error') throw new Error(row.error ?? '文档索引失败')
      if (row.status === 'ready') {
        notify(
          `文档索引就绪：${row.fileCount} 个文件 / ${row.chunkCount} 块` +
            (row.unsupportedCount > 0 ? `，${row.unsupportedCount} 个未识别` : ''),
          4000,
        )
        return
      }
    }
    throw new Error('文档索引仍在后台进行，可稍后重试')
  } catch (error) {
    if (epoch === getEpoch()) setError(errorText(error))
  } finally {
    if (epoch === getEpoch()) setDocIndexing(false)
  }
}

export async function searchWorkspaceDocIndex({
  rootId,
  query,
  epoch,
  getEpoch,
  notify,
  setError,
  setDocHits,
  setDocSearching,
}: IndexTaskContext & {
  query: string
  setDocHits: (hits: DocSearchHit[]) => void
  setDocSearching: (value: boolean) => void
}): Promise<void> {
  setDocSearching(true)
  setError('')
  try {
    const { hits } = await api.docIndexSearch(query, rootId, 20)
    if (epoch !== getEpoch()) return
    setDocHits(hits)
    if (hits.length === 0) notify('文档索引里没有匹配片段；如果文件是新加的，先重建索引。', 4000)
  } catch (error) {
    if (epoch === getEpoch()) setError(errorText(error))
  } finally {
    if (epoch === getEpoch()) setDocSearching(false)
  }
}
