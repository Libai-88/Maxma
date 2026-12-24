import { useCallback, useEffect } from 'react'
import { Maximize2, Minus, Pin, PinOff, Sparkles } from 'lucide-react'
import { ChatWindow } from '@/components/chat/ChatWindow'
import { ChatInput } from '@/components/chat/ChatInput'
import { PendingInteractionDock } from '@/components/chat/PendingInteractionDock'
import { LiveVoiceBar } from '@/views/companion/LiveVoiceBar'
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
  const dockedInteractionId = pendingInteractions[0]?.interaction.interactionId ?? null
  const dockedPlanId = pendingPlan?.plan.planId ?? null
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
      return sendPlanResponse(d.planId, d.action, d.modifiedPlan)
    }
    if (payload.action === 'undo') {
      void api.undoMessages(sessionId, 1).then((r) => { if (r.deleted_count > 0) chat.removeTurns(1) }).catch(() => {})
    }
    return false
  }

  const onSend = useCallback((text: string, refs: ParsedRef[], providerId?: string, modelName?: string, clientMsgId?: string) => {
    return chat.send(text, refs, providerId, modelName, clientMsgId)
  }, [chat])

  const currentSessionName = sessions.find((s) => s.session_id === sessionId)?.name || ''

  return (
    <div
      data-companion-view="compact"
      className="flex h-full w-full flex-col border border-border"
      style={{ background: 'var(--background)' }}
    >
      <header
        className="flex h-11 shrink-0 items-center gap-1.5 border-b border-border px-2.5"
        onDoubleClick={(e) => { if ((e.target as HTMLElement).tagName !== 'SELECT' && !(e.target as HTMLElement).closest('button')) onCollapseOrb() }}
      >
        <Sparkles className="size-4 shrink-0" style={{ color: 'var(--brand)' }} />
        <select
          aria-label="切换会话"
          value={sessionId || ''}
          onChange={(e) => onSessionChange(e.target.value)}
          className="min-w-0 flex-1 bg-transparent px-1 py-1 text-caption text-foreground outline-none"
        >
          {!sessionId && <option value="">新会话</option>}
          {sessions.map((s) => (
            <option key={s.session_id} value={s.session_id}>{s.name || `${s.session_id.slice(0, 8)}`}</option>
          ))}
        </select>
        <button type="button" title={pinned ? '取消置顶' : '置顶小窗'} aria-label={pinned ? '取消置顶' : '置顶小窗'} onClick={onTogglePin} className="flex size-7 items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground">
          {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
        </button>
        <button type="button" title="展开为完整应用（一键全屏）" aria-label="展开为完整应用" onClick={onExpandFull} className="flex size-7 items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground">
          <Maximize2 className="size-3.5" />
        </button>
        <button type="button" title="收成悬浮球" aria-label="收成悬浮球" onClick={onCollapseOrb} className="flex size-7 items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground">
          <Minus className="size-3.5" />
        </button>
        <button type="button" title="隐藏到托盘" aria-label="隐藏悬浮窗到托盘" onClick={() => { void window.maxmaDesktop?.companion?.hideToTray() }} className="flex size-7 items-center justify-center text-caption text-muted-foreground hover:bg-accent hover:text-foreground">
          ×
        </button>
      </header>

      {liveSlot ?? <LiveVoiceBar chat={chat} sessionId={sessionId} />}
      <div className="px-2 pt-1 text-micro text-muted-foreground">{currentSessionName || '当前会话'}</div>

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
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <p className="text-ui font-medium">有什么想让我帮你做的？</p>
            <p className="text-caption text-muted-foreground">功能与主窗口一致，界面更轻；点右上角展开即可切回完整应用。</p>
          </div>
        )}
      </div>

      {frontend === 'kanna' && pendingInteractions.length > 0 && (
        <div className="px-2"><PendingInteractionDock interactions={pendingInteractions} plan={pendingPlan} onAction={handleToolAction} onPlanRespond={handleToolAction} /></div>
      )}

      <div className="shrink-0 px-1 pb-1">
        <ChatInput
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
