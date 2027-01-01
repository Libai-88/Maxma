import { useCallback, useEffect } from 'react'
import { ListChecks, Maximize2, Mic, Monitor, MoreHorizontal } from 'lucide-react'
import { ChatWindow } from '@/components/chat/ChatWindow'
import { ChatInput } from '@/components/chat/ChatInput'
import { PendingInteractionDock } from '@/components/chat/PendingInteractionDock'
import { LiveVoiceBar } from '@/views/companion/LiveVoiceBar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useChat } from '@/hooks/useChat'
import { useSessionStore } from '@/stores/session'
import { useChatStore } from '@/stores/chat'
import { useFrontendStore } from '@/stores/frontend'
import { api } from '@/api'
import { setModelSelection, SELECTED_MODEL_KEY, SELECTED_PROVIDER_KEY } from '@/lib/modelSelection'
import { safeGetItem } from '@/lib/storage'
import { pendingInteractionsFromTurns, pendingPlanFromTurns } from '@/lib/pendingInteractions'
import { showToast } from '@/lib/toast'
import { runShellCommand, runSlashCommand } from '@/components/chat/slashCommands'
import type { ParsedRef } from '@/utils/references'

export interface CompactViewProps {
  pinned: boolean
  onTogglePin: () => void
  onExpandFull: () => void
  onCollapseOrb: () => void
  onSessionChange: (sessionId: string) => void
  liveSlot?: React.ReactNode
}

/**
 * 小窗（420×680）只有一条主路径：选会话 → 说事 → 展开去干。
 * 头部只留「展开全屏」一个主操作，其余窗口动作收进 ⋯；
 * 原先五个同等重量的按钮挤在 44px 里、以及双击头部收球这种误触陷阱都已移除。
 */
/**
 * 空态的起手式：三条真实可发送的指令，覆盖"整理 / 语音 / 看屏操作"三条主路径。
 * 空态不是展示文案的地方，它应该替用户把第一句话写出来。
 */
const QUICK_STARTS = [
  { icon: ListChecks, label: '帮我整理今天要处理的事，按优先级排', text: '帮我整理今天要处理的事，按优先级列出来' },
  { icon: Mic, label: '打开语音，我直接说', text: '打开实时语音，我直接说' },
  { icon: Monitor, label: '看一下我屏幕上的窗口，帮我操作', text: '看一下我屏幕上的窗口，帮我完成接下来的操作' },
] as const

export function CompactView({ pinned, onTogglePin, onExpandFull, onCollapseOrb, onSessionChange, liveSlot }: CompactViewProps) {
  const sessionId = useSessionStore((s) => s.sessionId)
  const sessions = useSessionStore((s) => s.sessions)
  const availableModels = useChatStore((s) => s.availableModels)
  const chat = useChat(sessionId || '')
  const frontend = useFrontendStore((s) => s.frontend)

  useEffect(() => {
    void useChatStore.getState().fetchAvailableModels?.()
    if (sessions.length === 0) void useSessionStore.getState().initIfNeeded()
  }, [sessions.length])

  const allTurns = [...chat.turns, ...(chat.currentTurn ? [chat.currentTurn] : [])]
  const hasMessages = allTurns.length > 0
  const pendingInteractions = pendingInteractionsFromTurns(allTurns)
  const pendingPlan = pendingPlanFromTurns(allTurns)
  const dockedInteractionId = frontend === 'kanna' ? pendingInteractions[0]?.interaction.interactionId ?? null : null
  const dockedPlanId = frontend === 'kanna' ? pendingPlan?.plan.planId ?? null : null
  const { sendUserResponse, sendPlanResponse, connected, isStreaming, privateMode, shellRunning } = chat

  const markFlag = (interactionId: string, field: 'submitted' | 'responded', value: unknown) => {
    const ch = useChatStore.getState().getChannel(sessionId)
    if (!ch) return
    for (const t of [ch.currentTurn, ...ch.turns]) {
      if (!t) continue
      for (const ev of t.events) {
        if (ev.kind === 'tool' && ev.interaction?.interactionId === interactionId) {
          if (field === 'submitted') ev.interaction.submitted = Boolean(value)
          else ev.interaction.responded = value as 'yes' | 'no'
        }
      }
    }
    useChatStore.getState().bump()
  }

  const handleToolAction = (payload: { action: string; data?: unknown }) => {
    if (payload.action === 'user_response') {
      const d = payload.data as { interactionId: string; response: string | string[] }
      if (!sendUserResponse(d.interactionId, d.response)) { showToast('连接已断开，无法提交', 'error'); return false }
      markFlag(d.interactionId, 'submitted', true)
      const resp = Array.isArray(d.response) ? d.response[0] : d.response
      if (resp === 'yes' || resp === 'no') markFlag(d.interactionId, 'responded', resp)
      return true
    }
    if (payload.action === 'approve_and_auto') {
      const d = payload.data as { interactionId: string }
      if (!sendUserResponse(d.interactionId, 'yes')) { showToast('连接已断开，无法批准', 'error'); return false }
      markFlag(d.interactionId, 'submitted', true)
      markFlag(d.interactionId, 'responded', 'yes')
      void api.setSessionPermissionMode(sessionId, 'auto').then((res) => {
        const ch = useChatStore.getState().getChannel(sessionId)
        if (ch) { ch.permissionMode = res.permission_mode; useChatStore.getState().bump() }
      }).catch(() => {})
      return true
    }
    if (payload.action === 'set_ask_submitted') {
      markFlag((payload.data as { interactionId: string }).interactionId, 'submitted', true)
      return true
    }
    if (payload.action === 'set_responded') {
      const d = payload.data as { interactionId: string; responded: 'yes' | 'no' }
      markFlag(d.interactionId, 'responded', d.responded)
      return true
    }
    if (payload.action === 'plan_respond') {
      const d = payload.data as { planId: string; action: 'approve' | 'modify' | 'reject'; modifiedPlan?: string }
      if (!sendPlanResponse(d.planId, d.action, d.modifiedPlan)) return false
      if (pendingPlan?.plan.planId === d.planId) {
        pendingPlan.plan.status = d.action === 'approve' ? 'approved' : d.action === 'reject' ? 'rejected' : 'modified'
        useChatStore.getState().bump()
      }
      return true
    }
    if (payload.action === 'undo') {
      void api.undoMessages(sessionId, 1).then((r) => { if (r.deleted_count > 0) chat.removeTurns(1) }).catch(() => {})
    }
    return false
  }

  const onSend = useCallback((text: string, refs: ParsedRef[], providerId?: string, modelName?: string, clientMsgId?: string) => {
    return chat.send(text, refs, providerId, modelName, clientMsgId)
  }, [chat])

  return (
    <div
      data-companion-view="compact"
      className="flex h-full w-full flex-col border border-border"
      style={{ background: 'var(--background)' }}
    >
      <header className="companion-compact-header flex h-11 shrink-0 items-center gap-2 px-2.5">
        <span className="companion-brand-dot" aria-hidden="true" />
        <select
          aria-label="切换会话"
          value={sessionId || ''}
          onChange={(e) => onSessionChange(e.target.value)}
          className="companion-session-pill"
        >
          {!sessionId && <option value="">新会话</option>}
          {sessions.map((s) => (
            <option key={s.session_id} value={s.session_id}>{s.name || `${s.session_id.slice(0, 8)}`}</option>
          ))}
        </select>
        <button
          type="button"
          title="展开为完整应用（一键全屏）"
          aria-label="展开为完整应用"
          onClick={onExpandFull}
          className="companion-icon-button"
        >
          <Maximize2 className="size-3.5" />
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="更多窗口操作"
            title="置顶、收成球、隐藏到托盘"
            className="companion-icon-button"
          >
            <MoreHorizontal className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44">
            <DropdownMenuItem onClick={onTogglePin}>{pinned ? '取消置顶' : '置顶小窗'}</DropdownMenuItem>
            <DropdownMenuItem onClick={onCollapseOrb}>收成悬浮球</DropdownMenuItem>
            <DropdownMenuItem onClick={() => { void window.maxmaDesktop?.companion?.hideToTray() }}>隐藏到托盘</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {liveSlot ?? <LiveVoiceBar chat={chat} sessionId={sessionId} />}

      <div className="relative flex min-h-0 flex-1 flex-col px-1">
        {hasMessages ? (
          <ChatWindow
            sessionId={sessionId}
            turns={chat.turns}
            currentTurn={chat.currentTurn}
            isStreaming={isStreaming}
            error={chat.error}
            errorCategory={chat.errorCategory}
            errorTraceId={chat.errorTraceId}
            errorDiagnostic={chat.errorDiagnostic}
            privateMode={privateMode}
            onAction={handleToolAction}
            onRetry={() => { const last = chat.turns.filter((t) => t.userMessage).pop(); if (last?.userMessage) chat.send(last.userMessage) }}
            retryFailedVisible={connected && !isStreaming && chat.failedTurnIndex != null}
            onRetryFailed={() => { const last = chat.turns.filter((t) => t.userMessage).pop(); if (last?.userMessage) chat.send(last.userMessage) }}
            onDismissError={chat.dismissError}
            onCite={() => {}}
            onPin={(p) => { void navigator.clipboard?.writeText(p.content).then(() => showToast('已复制内容', 'info')) }}
            onPlanRespond={handleToolAction}
            onSendToChat={(m) => chat.send(m)}
            historyHasMore={chat.historyHasMore}
            historyLoading={chat.historyLoading}
            onLoadEarlier={() => chat.loadEarlierHistory()}
            dockedInteractionId={dockedInteractionId}
            dockedPlanId={dockedPlanId}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-5 text-center">
            <p className="companion-empty-title">想让我做点什么？</p>
            <p className="max-w-[19rem] text-ui leading-relaxed text-muted-foreground">短按球开小窗，长按球直接说话；右上角 ⤢ 展开完整应用。</p>
            <div className="companion-quick-list">
              {QUICK_STARTS.map((q) => (
                <button
                  key={q.label}
                  type="button"
                  className="companion-quick-row"
                  onClick={() => { void onSend(q.text, []) }}
                >
                  <q.icon className="size-4 shrink-0 text-brand" />
                  <span className="min-w-0 flex-1 truncate">{q.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {frontend === 'kanna' && (
        <div className="px-2"><PendingInteractionDock key={sessionId} interactions={pendingInteractions} plan={pendingPlan} onAction={handleToolAction} onPlanRespond={handleToolAction} /></div>
      )}

      <div className="shrink-0 px-1 pb-1">
        <ChatInput
          compact
          sessionId={sessionId || undefined}
          isStreaming={isStreaming}
          shellRunning={Boolean(shellRunning)}
          connected={connected}
          canSend={connected}
          models={availableModels}
          initialProviderId={safeGetItem(SELECTED_PROVIDER_KEY) || ''}
          initialModelName={safeGetItem(SELECTED_MODEL_KEY) || ''}
          onSend={onSend}
          onCollaboration={(mode, message) => chat.sendCollaborationMessage(mode, message)}
          queued={chat.queuedMessages}
          onClearQueue={chat.clearQueuedMessages}
          onStop={() => { void chat.cancel() }}
          onModelChange={(p, m) => setModelSelection(p, m)}
          onSlashCommand={(name, args) => runSlashCommand(name, args, { sessionId, isStreaming, privateMode, autoApprove: chat.autoApprove, planMode: false, setPrivateMode: chat.setPrivateMode, setAutoApprove: chat.setAutoApprove, setPlanMode: () => {}, sendPlanMode: chat.sendPlanMode, sendGoalAction: chat.sendGoalAction, sendCheckpointAction: chat.sendCheckpointAction, removeTurns: chat.removeTurns, retryLast: () => {}, sendRaw: (t) => chat.send(t) })}
          onShellCommand={(command, exclude) => runShellCommand(command, exclude, sessionId)}
          draftEnabled={!privateMode}
        />
      </div>
    </div>
  )
}
