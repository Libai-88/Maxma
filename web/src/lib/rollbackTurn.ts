import { api } from '@/api'
import { showToast } from '@/lib/toast'
import { confirmAction } from '@/components/common/ConfirmDialog'

export interface RollbackTurnDeps {
  sessionId: string
  turnIndex: number
  turnsLength: number
  isStreaming: boolean
  isInFlight: () => boolean
  setInFlight: (v: boolean) => void
  removeTurns: (n: number) => void
  reload: () => Promise<void>
}

export async function runRollbackBeforeTurn(d: RollbackTurnDeps): Promise<boolean> {
  const { turnIndex: idx, turnsLength } = d
  if (!Number.isInteger(idx) || idx < 0 || idx >= turnsLength) {
    showToast('找不到要回退的对话轮次', 'warning')
    return false
  }
  const rounds = turnsLength - idx
  if (rounds > 100) { showToast('单次最多回退 100 轮对话', 'warning'); return false }
  if (d.isStreaming) { showToast('正在生成回复，请等待本轮完成后再回退', 'warning'); return false }
  const ok = await confirmAction({
    message: `回退到本轮之前？将从服务端撤回本轮及之后共 ${rounds} 轮对话。注意：此操作只回退对话记录，不回滚已写入磁盘的文件（文件请在「变更」面板单独回退）。`,
    confirmText: '回退对话',
  })
  if (!ok || d.isInFlight()) return false
  d.setInFlight(true)
  try {
    const result = await api.undoMessages(d.sessionId, rounds)
    if (result.deleted_count > 0) {
      d.removeTurns(rounds)
      await d.reload()
      showToast('已回退到本轮之前（已撤回并刷新会话分支）', 'info')
      return true
    }
    showToast('服务端未撤回任何消息', 'warning')
    return false
  } catch (e) {
    showToast('回退失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    return false
  } finally {
    d.setInFlight(false)
  }
}
