import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Presence } from '@/components/ui/presence'
import { Spinner } from '@/components/ui/spinner'
import { StatusDot } from '@/components/ui/status-dot'
import { PermissionModeControl } from '@/components/chat/PermissionModeControl'
import { runShellCommand, runSlashCommand } from '@/components/chat/slashCommands'
import { NextPromptChips } from '@/components/chat/NextPromptChips'
import { useNextPrompts } from '@/hooks/useNextPrompts'
import { focusComposerAtEnd } from '@/lib/focusComposer'
import { ExtensionPromptDialog } from '@/components/chat/ExtensionPromptDialog'
import { SessionTreeDialog } from '@/components/chat/SessionTreeDialog'
import { ContextRing } from '@/components/ui/context-ring'
import { Switch } from '@/components/ui/switch'
import { ChatWindow } from '@/components/chat/ChatWindow'
import { SessionTabs } from '@/components/chat/SessionTabs'
import { ChatInput, type ChatInputProps } from '@/components/chat/ChatInput'
import { PendingInteractionDock } from '@/components/chat/PendingInteractionDock'
import { ModelSettings, contextWindowOf } from '@/components/chat/ChatModelSettings'
import { NoProviderGuide, ProviderLoadFailure } from '@/components/chat/ChatSetupGate'
import { ExtensionUiChrome } from '@/components/chat/ExtensionUiChrome'
import { ConnectionNoticeBar } from '@/components/chat/ConnectionNoticeBar'
import { ConversationHeading, ConversationSuggestions } from '@/components/chat/ConversationIntro'
import { WorkbenchHost } from '@/components/workbench/WorkbenchHost'
import type { WorkbenchDecisionPayload } from '@/components/workbench/paneProps'
import type { ModelInfo } from '@/types/chat'
import { useChat } from '@/hooks/useChat'
import { useConversationLaunch } from '@/hooks/useConversationLaunch'
import { useChatStore } from '@/stores/chat'
import { useSessionStore } from '@/stores/session'
import { useProviderStore } from '@/stores/provider'
import { useFrontendStore } from '@/stores/frontend'
import { useWorkbenchStore } from '@/stores/workbench'
import { api } from '@/api'
import { safeGetItem } from '@/lib/storage'
import {
  setModelSelection,
  SELECTED_MODEL_KEY,
  SELECTED_PROVIDER_KEY,
} from '@/lib/modelSelection'
import { pendingInteractionsFromTurns, pendingPlanFromTurns } from '@/lib/pendingInteractions'
import { showToast } from '@/lib/toast'
import { runRollbackBeforeTurn } from '@/lib/rollbackTurn'
import type { ParsedRef } from '@/utils/references'
import type { StoryboardSeed } from '@/lib/conversationStoryboard'
import { PanelRight, RotateCcw, GitBranch, Lock, Copy, FileDown, BarChart3, Film } from 'lucide-react'

const ConversationStoryboard = lazy(() => import('@/components/chat/ConversationStoryboard').then(({ ConversationStoryboard }) => ({ default: ConversationStoryboard })))

export default function ChatView() {
  const sessionId = useSessionStore((s) => s.sessionId)
  const sessions = useSessionStore((s) => s.sessions)
  const switchSession = useSessionStore((s) => s.switchSession)
  const refreshSessions = useSessionStore((s) => s.refreshSessions)
  const hasProviders = useProviderStore((s) => s.hasProviders)
  const providerLoaded = useProviderStore((s) => s.loaded)
  const frontend = useFrontendStore((s) => s.frontend)
  const availableModels = useChatStore((s) => s.availableModels)
  const fetchAvailableModels = useChatStore((s) => s.fetchAvailableModels)
  const markSessionView = useChatStore((s) => s.markSessionView)
  const channels = useChatStore((s) => s.channels)
  // 旧实现订阅 version 只为让 channel 上的 taskBrief/taskReview 可变对象触发重渲染。
  // 改成派生字符串 selector：每次 bump 都重算，但值不变时 zustand 不会重渲染整页。
  const channelUiStamp = useChatStore((s) => {
    const ch = s.channels.get(sessionId ?? '')
    if (!ch) return ''
    // 只取变化会改变 UI 的短字段。原来 JSON.stringify 整个 taskBrief（executionPrompt
    // 可达数万字符）每次 store set 都跑一遍，纯分配垃圾。
    const brief = ch.taskBrief as { status?: string; turnId?: string; turn_id?: string } | null
    const review = ch.taskReview as { status?: string; turnId?: string; turn_id?: string } | null
    return `${brief?.status ?? ''}:${brief?.turnId ?? brief?.turn_id ?? ''}|${review?.status ?? ''}:${review?.turnId ?? review?.turn_id ?? ''}`
  })
  void channelUiStamp
  const workbenchOpen = useWorkbenchStore((s) => s.isOpen)
  const workbenchActions = useRef({
    toggle: () => useWorkbenchStore.getState().toggle(),
    addCard: (payload: Parameters<ReturnType<typeof useWorkbenchStore.getState>['addCard']>[0], targetSessionId?: string) => useWorkbenchStore.getState().addCard(payload, targetSessionId),
    markArtifactActionSubmitted: (id: string, action: string) => useWorkbenchStore.getState().markArtifactActionSubmitted(id, action),
  })

  const chat = useChat(sessionId)
  const {
    connected, isStreaming, turns, currentTurn, error, errorCategory, errorTraceId, errorDiagnostic,
    failedTurnIndex, taskTrackerData, send, cancel, answerTaskBrief, executeTaskBrief, cancelTaskBrief,
    sendCollaborationMessage, sendTaskReview, sendUserResponse, sendExtensionUiResponse, sendArtifactAction, sendPlanResponse,
    removeTurns, dismissError, privateMode, setPrivateMode, autoApprove, setAutoApprove,
    reconnectExhausted, reconnect, reconnectAttempts, disconnectedAt, foreignTurnActive, goalState, contextUsage,
    sendPlanMode, sendCheckpointAction, sendGoalAction, reloadTurnsFromBackend, queuedMessages,
    shellRunning, clearQueuedMessages,
    historyHasMore, historyLoading, loadEarlierHistory,
  } = chat

  const stopCurrent = () => {
    void cancel().then((ok) => {
      if (!ok) window.dispatchEvent(new CustomEvent('maxma:error', { detail: { message: '连接已断开，无法停止当前任务' } }))
    })
  }

  const [providerLoadFailed, setProviderLoadFailed] = useState(false)
  const [providerRetrying, setProviderRetrying] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!moreMenuOpen) return
    const dismiss = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMoreMenuOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [moreMenuOpen])
  const [sessionAction, setSessionAction] = useState<string | null>(null)
  const [sessionStats, setSessionStats] = useState<Record<string, unknown> | null>(null)
  /** 会话重命名草稿：打开菜单时用当前名字回填（没有名字就是空，不是 id）。 */
  const [nameDraft, setNameDraft] = useState('')
  const currentSession = sessions.find((s) => s.session_id === sessionId)

  const saveSessionName = async () => {
    if (!sessionId) return
    try {
      const r = await api.setSessionName(sessionId, nameDraft.trim())
      await refreshSessions()
      showToast(r.name ? `已命名为「${r.name}」` : '已清除会话名，标题退回首条消息', 'info')
    } catch (e) {
      showToast(`重命名失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  const cloneCurrentSession = async () => {
    if (!sessionId || sessionAction) return
    setSessionAction('clone')
    try {
      const r = await api.cloneSession(sessionId)
      await refreshSessions()
      await switchSession(r.session_id)
      setMoreMenuOpen(false)
      showToast(`已克隆 ${r.entry_count} 条 entry，切换到副本`, 'success')
    } catch (e) {
      showToast(`克隆失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setSessionAction(null)
    }
  }

  const exportCurrentSession = async (kind: 'html' | 'jsonl') => {
    if (!sessionId || sessionAction) return
    setSessionAction(kind)
    try {
      const r = kind === 'html'
        ? await api.exportSessionHtml(sessionId)
        : await api.exportSessionJsonl(sessionId)
      if (r.path && window.maxmaDesktop?.revealPath) {
        await window.maxmaDesktop.revealPath(r.path).catch(() => {})
      }
      showToast(r.path ? `已导出到 ${r.path}` : '已导出（后端未返回路径）', 'success')
    } catch (e) {
      showToast(`导出失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setSessionAction(null)
    }
  }

  const loadSessionStats = async () => {
    if (!sessionId || sessionAction) return
    setSessionAction('stats')
    try {
      setSessionStats(await api.getSessionStats(sessionId))
    } catch (e) {
      showToast(`读取统计失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setSessionAction(null)
    }
  }
  const [treeOpen, setTreeOpen] = useState(false)
  const [storyboard, setStoryboard] = useState<{ sessionId: string; seed?: StoryboardSeed } | null>(null)
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false)
  const [taskBriefAnswer, setTaskBriefAnswer] = useState('')
  const [taskBriefPrompt, setTaskBriefPrompt] = useState('')
  const [planMode, setPlanMode] = useState(false)
  const [quotes, setQuotes] = useState<Array<{ label: string; preview: string }>>([])
  const chatColumnRef = useRef<HTMLDivElement>(null)
  const regenInFlight = useRef(false)
  const undoInFlight = useRef(false)

  const channel = channels.get(sessionId)
  const taskBrief = channel?.taskBrief ?? null
  const taskReview = channel?.taskReview ?? null
  const hasMessages = turns.length > 0 || !!currentTurn
  const launch = useConversationLaunch(chatColumnRef, sessionId, hasMessages)
  const noUsableModels = providerLoaded && availableModels.length === 0
  const isSubagent = sessions.some((s) => s.session_id === sessionId && s.is_subagent)
  const kannaDesk = frontend === 'kanna' && !isSubagent
  const allTurns = useMemo(() => [...turns, ...(currentTurn ? [currentTurn] : [])], [turns, currentTurn])
  // 通道里的轮次对象是原地更新的；每次渲染直接派生，确保实时到达与提交后的
  // 待处理状态都能立即反映到停靠区。
  const pendingInteractions = pendingInteractionsFromTurns(allTurns)
  const pendingPlan = pendingPlanFromTurns(allTurns)
  const dockedInteractionId = frontend === 'kanna' ? pendingInteractions[0]?.interaction.interactionId ?? null : null
  const dockedPlanId = frontend === 'kanna' ? pendingPlan?.plan.planId ?? null : null
  const dockActive = Boolean(dockedInteractionId || dockedPlanId)

  // NEXT-PROMPT-001：答完就要三条下一轮建议，逻辑在 useNextPrompts 里
  // （幂等键、8s 超时、换轮丢弃都在那一处维护）。
  useNextPrompts({
    sessionId,
    turnId: taskReview?.turnId ?? null,
    answer: taskReview?.answer ?? '',
    question: allTurns.find((turn) => turn.id === taskReview?.turnId)?.userMessage ?? '',
    // 与 ChatInput 发送时读的是同一份选择，建议才会用用户正在用的那个渠道。
    provider: safeGetItem(SELECTED_PROVIDER_KEY) || '',
    model: safeGetItem(SELECTED_MODEL_KEY) || '',
    isStreaming,
  })

  // 会话级 presence：切页后仍能看到流式任务状态反馈
  useEffect(() => {
    if (sessionId) markSessionView(sessionId, true)
    return () => { if (sessionId) markSessionView(sessionId, false) }
  }, [sessionId, markSessionView])

  // 统计属于单个会话，切换后必须丢弃，避免在副本/新会话里显示上一份数字。
  useEffect(() => { setSessionStats(null) }, [sessionId])

  const loadProvidersWithStatus = async () => {
    await useProviderStore.getState().loadProviders()
    setProviderLoadFailed(!useProviderStore.getState().loaded && useProviderStore.getState().allProviders.length === 0)
  }

  useEffect(() => {
    void loadProvidersWithStatus().then(() => void fetchAvailableModels())
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const retryLoadProviders = async () => {
    if (providerRetrying) return
    setProviderRetrying(true)
    try {
      await loadProvidersWithStatus()
      await fetchAvailableModels()
    } finally { setProviderRetrying(false) }
  }

  // 任务对齐状态切换时重置输入
  useEffect(() => {
    setTaskBriefAnswer('')
    if (taskBrief?.status === 'ready') setTaskBriefPrompt(taskBrief.executionPrompt ?? '')
  }, [taskBrief])

  // 全局快捷键只剩 Esc 停生成：Ctrl/Cmd+L、Ctrl/Cmd+N、Ctrl/Cmd+K 由 AppShell 统一接管
  // （它们都要导航，放在 Router 里才不会一开始就派发失效事件）。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (!isStreaming && !shellRunning)) return
      // 弹窗自己已经处理过 Esc（Radix 会 preventDefault）：关确认框不应顺带取消生成。
      if (e.defaultPrevented) return
      if ((e.target as Element | null)?.closest?.('[role="dialog"],[role="alertdialog"]')) return
      void cancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isStreaming, shellRunning, cancel])

  const onSend = (text: string, refs: ParsedRef[], providerId?: string, modelName?: string, clientMsgId?: string): boolean => {
    // 选区引用作为 refs 的一部分发出（与旧 ChatView 一致）；发送成功才清空。
    const quoteRefs = quotes.map((q) => ({ type: 'selection', label: q.label, preview: q.preview }) as ParsedRef)
    const origin = launch.capture()
    const sent = send(text, [...refs, ...quoteRefs], providerId, modelName, clientMsgId)
    if (sent) {
      launch.start(origin)
      setQuotes([])
    }
    return sent
  }

  // 生成式界面的按钮回调必须引用稳定：聊天流里历史轮次的 Markdown 靠 memo 跳过重渲染，
  // 每次渲染新建一个函数会让 memo 全部失效。用 ref 转发到最新的 onSend，语义不变。
  const onSendRef = useRef(onSend)
  onSendRef.current = onSend
  const handleSendToChat = useCallback((message: string) => onSendRef.current(
    message,
    [],
    safeGetItem(SELECTED_PROVIDER_KEY) || undefined,
    safeGetItem(SELECTED_MODEL_KEY) || undefined,
  ), [])

  const onSlashCommand = (name: string, args: string) => runSlashCommand(name, args, {
    sessionId, isStreaming, privateMode, autoApprove, planMode,
    setPrivateMode, setAutoApprove, setPlanMode: setPlanMode,
    sendPlanMode, sendGoalAction, sendCheckpointAction, removeTurns,
    retryLast: handleRetryLast,
    // EXT-UI-001 / PROMPT-TPL-001：未登记的命令透传给引擎（扩展命令 / prompt templates）
    sendRaw: (text: string) => send(text),
  })

  // 流式事件频繁更新 ChatView，输入框的操作仍须使用当前会话的处理函数。
  const composerActions = useRef({ onSlashCommand, stopCurrent, clearQueuedMessages, sendCollaborationMessage, runShellCommand, sessionId })
  composerActions.current = { onSlashCommand, stopCurrent, clearQueuedMessages, sendCollaborationMessage, runShellCommand, sessionId }
  const composerHandlers = useMemo(() => ({
    onSend: ((...args) => onSendRef.current(...args)) as ChatInputProps['onSend'],
    onStop: () => composerActions.current.stopCurrent(),
    onClearQueue: () => composerActions.current.clearQueuedMessages(),
    onSlashCommand: (name: string, args: string) => composerActions.current.onSlashCommand(name, args),
    onShellCommand: (command: string, exclude: boolean) => {
      const actions = composerActions.current
      return actions.runShellCommand(command, exclude, actions.sessionId)
    },
    onCollaboration: (mode: 'steer' | 'follow_up', message: string) => {
      const text = message.trim()
      return Boolean(text && composerActions.current.sendCollaborationMessage(mode, text))
    },
  }), [])

  const handleQuickStart = (message: string) => {
    if (kannaDesk) {
      window.dispatchEvent(new CustomEvent('maxma:append-composer', { detail: { sessionId, text: message, source: 'starter' } }))
      return
    }
    window.dispatchEvent(new CustomEvent('maxma:set-composer', { detail: message }))
    window.dispatchEvent(new CustomEvent('maxma:focus-composer'))
  }

  const markInteractionSubmitted = (interactionId: string) => {
    if (!interactionId) return
    for (const ch of channels.values()) {
      for (const turn of [ch.currentTurn, ...ch.turns]) {
        if (!turn) continue
        for (const ev of turn.events) {
          if (ev.kind === 'tool' && ev.interaction?.interactionId === interactionId) ev.interaction.submitted = true
        }
      }
    }
    useChatStore.getState().bump()
  }

  const markInteractionResponded = (interactionId: string, responded: 'yes' | 'no') => {
    for (const ch of channels.values()) {
      for (const turn of [ch.currentTurn, ...ch.turns]) {
        if (!turn) continue
        for (const ev of turn.events) {
          if (ev.kind === 'tool' && ev.interaction?.interactionId === interactionId) ev.interaction.responded = responded
        }
      }
    }
    useChatStore.getState().bump()
  }

  const handleUndo = async () => {
    if (undoInFlight.current) return
    if (isStreaming) { showToast('正在生成回复，请等待本轮完成后撤回', 'warning'); return }
    undoInFlight.current = true
    try {
      const result = await api.undoMessages(sessionId, 1)
      if (result.deleted_count > 0) removeTurns(1)
      else showToast('没有可撤回的消息', 'warning')
    } catch (e) {
      showToast('撤回失败: ' + (e instanceof Error ? e.message : String(e)), 'error')
    } finally { undoInFlight.current = false }
  }

  const removeRoundsAndResend = async (index: number, resend: boolean) => {
    if (regenInFlight.current || undoInFlight.current) return
    if (isStreaming) { showToast('正在生成回复，请等待本轮完成后重试', 'warning'); return }
    const ch = channels.get(sessionId)
    if (!ch || index < 0 || index >= ch.turns.length) return
    const message = ch.turns[index].userMessage
    if (!message) return
    const roundsToRemove = ch.turns.length - index
    if (roundsToRemove > 100) { showToast('对话过长，无法重新生成该轮（最多撤回 100 轮）', 'error'); return }
    if (resend && !connected) { showToast('连接已断开，无法重新生成，请等待连接恢复后再试', 'error'); return }
    regenInFlight.current = true
    try {
      const result = await api.undoMessages(sessionId, roundsToRemove)
      if (result.deleted_count <= 0) { showToast('重新生成失败：无法撤回该轮对话', 'error'); return }
      removeTurns(roundsToRemove)
      if (resend) {
        if (!onSend(message, [])) {
          window.dispatchEvent(new CustomEvent('maxma:set-composer', { detail: message }))
          window.dispatchEvent(new CustomEvent('maxma:focus-composer'))
          showToast('暂时无法发送，原消息已放回输入框，请等待连接完成后再试', 'error')
        }
      } else {
        window.dispatchEvent(new CustomEvent('maxma:set-composer', { detail: message }))
        window.dispatchEvent(new CustomEvent('maxma:focus-composer'))
      }
    } catch (e) {
      showToast(`操作失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally { regenInFlight.current = false }
  }

  const handleRetryLast = () => {
    if (isStreaming) { showToast('正在生成回复，请等待完成后重试', 'warning'); return }
    const ch = channels.get(sessionId)
    const failedTurn = failedTurnIndex != null ? ch?.turns[failedTurnIndex] : undefined
    const message = failedTurn?.userMessage ?? ch?.turns[ch.turns.length - 1]?.userMessage
    if (!message) { showToast('没有可重试的消息', 'warning'); return }
    if (!onSend(message, [])) showToast('暂时无法发送，请等待连接完成后再试', 'error')
  }

  const handleToolAction = (payload: { action: string; data?: unknown }) => {
    if (payload.action === 'user_response') {
      const d = payload.data as { interactionId: string; response: string | string[] }
      if (!sendUserResponse(d.interactionId, d.response)) {
        showToast('连接已断开，无法提交', 'error')
        return false
      }
      markInteractionSubmitted(d.interactionId)
      const resp = Array.isArray(d.response) ? d.response[0] : d.response
      if (resp === 'yes' || resp === 'no') markInteractionResponded(d.interactionId, resp)
      return true
    } else if (payload.action === 'approve_and_auto') {
      const d = payload.data as { interactionId: string }
      if (!sendUserResponse(d.interactionId, 'yes')) { showToast('连接已断开，无法批准', 'error'); return false }
      markInteractionSubmitted(d.interactionId)
      markInteractionResponded(d.interactionId, 'yes')
      // 本会话切到自动执行：内核广播 permission_mode_updated，选择器随之收敛
      void api.setSessionPermissionMode(sessionId, 'auto')
        .then((res) => {
          const ch = useChatStore.getState().getChannel(sessionId)
          if (ch) { ch.permissionMode = res.permission_mode; useChatStore.getState().bump() }
          showToast('已切换到自动执行（本会话）')
        })
        .catch((e) => showToast('切换权限模式失败: ' + (e instanceof Error ? e.message : String(e)), 'error'))
      return true
    } else if (payload.action === 'set_ask_submitted') {
      markInteractionSubmitted((payload.data as { interactionId: string }).interactionId)
    } else if (payload.action === 'set_responded') {
      const d = payload.data as { interactionId: string; responded: 'yes' | 'no' }
      markInteractionResponded(d.interactionId, d.responded)
    } else if (payload.action === 'undo') {
      void handleUndo()
    } else if (payload.action === 'rollback_before_turn') {
      void runRollbackBeforeTurn({ sessionId, turnIndex: Number((payload.data as { index?: number } | undefined)?.index), turnsLength: channels.get(sessionId)?.turns.length ?? -1, isStreaming, isInFlight: () => undoInFlight.current, setInFlight: (v) => { undoInFlight.current = v }, removeTurns, reload: reloadTurnsFromBackend }); return true
    } else if (payload.action === 'regenerate') {
      void removeRoundsAndResend((payload.data as { index: number }).index, true)
    } else if (payload.action === 'edit_resend') {
      void removeRoundsAndResend((payload.data as { index: number }).index, false)
    } else if (payload.action === 'plan_respond') {
      const d = payload.data as { planId: string; action: 'approve' | 'modify' | 'reject'; modifiedPlan?: string }
      if (!sendPlanResponse(d.planId, d.action, d.modifiedPlan)) {
        showToast('连接已断开，无法提交计划', 'error')
        return false
      }
      const nextStatus = d.action === 'approve' ? 'approved' : d.action === 'reject' ? 'rejected' : 'modified'
      const ch = channels.get(sessionId)
      for (const turn of [...(ch?.turns ?? []), ...(ch?.currentTurn ? [ch.currentTurn] : [])]) {
        if (turn.planCard?.planId === d.planId && turn.planCard.status === 'pending') {
          turn.planCard.status = nextStatus
        }
      }
      useChatStore.getState().bump()
      return true
    }
  }

  const decisionActionRef = useRef<(payload: WorkbenchDecisionPayload) => boolean | void>(() => {})
  decisionActionRef.current = handleToolAction
  const handleDecisionAction = useCallback((payload: WorkbenchDecisionPayload) => decisionActionRef.current(payload), [])

  const handlePin = (payload: { type: 'code' | 'table' | 'summary'; title: string; content: string; sourceTool?: string }) => workbenchActions.current.addCard(payload, sessionId)

  // 工作台面板 memo 依赖稳定回调：ref 转发到最新的 hook 函数，语义不变。
  const artifactActionRef = useRef<(payload: { artifactId: string; actionId: string; token: string }) => void>(() => {})
  artifactActionRef.current = (payload) => {
    if (sendArtifactAction(payload.artifactId, payload.actionId, payload.token)) {
      workbenchActions.current.markArtifactActionSubmitted(payload.artifactId, payload.actionId)
    }
  }
  const handleArtifactAction = useCallback(
    (payload: { artifactId: string; actionId: string; token: string }) => artifactActionRef.current(payload),
    [],
  )

  const submitTaskBriefAnswer = () => {
    const answer = taskBriefAnswer.trim()
    if (answer && answerTaskBrief(answer)) setTaskBriefAnswer('')
  }
  /** 按反馈让 Agent 重做上一轮。返回 false 时不收用户输入（断线/空内容）。 */
  const reviseTask = (feedback: string): boolean => {
    const text = feedback.trim()
    if (!text) return false
    return sendTaskReview('revise', text)
  }

  /** 点一条建议 = 追加进草稿，不自动发送；用掉就把 chips 收起来。 */
  const pickNextPrompt = (text: string) => {
    if (!sessionId) return
    window.dispatchEvent(new CustomEvent('maxma:append-composer', { detail: { text, sessionId, source: 'next-prompt' } }))
    const ch = useChatStore.getState().channels.get(sessionId)
    if (ch?.nextPrompts) {
      ch.nextPrompts = null
      useChatStore.getState().bump()
    }
    // 点击后光标留在输入框：这条只是候选，用户多半要改一改再发。
    focusComposerAtEnd()
  }

  // ── 无 provider / 无模型引导 ──
  if (providerLoadFailed) {
    return <ProviderLoadFailure retrying={providerRetrying} onRetry={() => void retryLoadProviders()} />
  }

  if (!hasProviders || noUsableModels) {
    return <NoProviderGuide noUsableModels={noUsableModels} />
  }

  const models: ModelInfo[] = availableModels

  return (
    <div className="chat-view relative flex h-full min-h-0 flex-col">
      <SessionTabs>
        {contextWindowOf(contextUsage).window > 0 && (
          <ContextRing
            used={contextWindowOf(contextUsage).used}
            window={contextWindowOf(contextUsage).window}
            title="上下文窗口"
            note="这段对话占用的窗口比例；快满时会压缩较早的轮次。"
            freeLabel="剩余"
          />
        )}
        {planMode && <span className="shrink-0 text-caption text-muted-foreground max-sm:sr-only">计划模式</span>}
        {hasMessages && sessionId && <Button variant="ghost" size="icon-sm" aria-label="会话分镜" title="会话分镜" onClick={() => setStoryboard({ sessionId })}><Film /></Button>}
        <Button variant="ghost" size="icon-sm" aria-label="工作台" aria-expanded={workbenchOpen} onClick={() => workbenchActions.current.toggle()}><PanelRight /></Button>
        <div className="relative" ref={menuRef} onKeyDown={(event) => {
          if (event.key === 'Escape' && moreMenuOpen) {
            event.stopPropagation()
            setMoreMenuOpen(false)
            menuRef.current?.querySelector('button')?.focus()
          }
        }}>
          <Button variant="ghost" size="icon-sm" aria-label="更多会话操作" aria-expanded={moreMenuOpen} onClick={() => { setMoreMenuOpen((v) => !v); setNameDraft(currentSession?.name ?? '') }}>···</Button>
          <Presence open={moreMenuOpen} className="absolute right-0 top-9 z-40 w-72 max-w-[calc(100vw-1rem)]">
            <div role="menu" aria-label="更多会话操作" className="motion-presence-pop max-h-[calc(100dvh-4rem)] origin-top-right overflow-y-auto scrollbar-thin rounded-lg border border-[var(--nd-rule-strong)] bg-popover p-4 elev-3">
              <p className="mb-2 text-meta font-medium">会话设置</p>
              {/* 会话名此前只有 API、没有入口：每个会话的标题都是「会话 e941c2cb」。 */}
              <label className="mb-1 block text-caption text-muted-foreground" htmlFor="session-name-input">会话名称</label>
              <div className="mb-1 flex items-center gap-1.5">
                <Input
                  id="session-name-input"
                  value={nameDraft}
                  maxLength={80}
                  placeholder={currentSession?.preview?.slice(0, 20) || '给它起个名字'}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveSessionName() } }}
                  className="h-8 min-w-0 flex-1 text-ui"
                  disabled={!sessionId}
                />
                <Button variant="outline" size="sm" className="h-8 shrink-0" disabled={!sessionId} onClick={() => void saveSessionName()}>保存</Button>
              </div>
              <p className="mb-3 text-caption text-muted-foreground">留空即清除；没设名字时标题取首条消息。</p>
              <p className="mb-3 text-caption text-muted-foreground">输入 <code className="rounded-sm bg-muted px-1.5 py-1.5">/</code> 查看全部命令（如 /goal、/plan、/undo）</p>
              {goalState?.goal && (
                <p className="mb-2 text-meta text-muted-foreground">
                  目标：{goalState.goal.objective}
                  <span className="ml-1 opacity-70">（{goalState.goal.status === 'active' ? '进行中' : goalState.goal.status === 'paused' ? '已暂停' : goalState.goal.status === 'complete' ? '已完成' : goalState.goal.status}）</span>
                </p>
              )}
              <Button
                variant="outline"
                size="sm"
                className="mb-2 w-full justify-start"
                onClick={() => { setMoreMenuOpen(false); setTreeOpen(true) }}
                disabled={!sessionId}
              >
                <GitBranch className="mr-1.5 size-3.5" /> 会话分支
                <span className="ml-auto text-caption text-muted-foreground">查看 / 分叉</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="mb-2 w-full justify-start"
                disabled={!sessionId || sessionAction !== null}
                onClick={() => void cloneCurrentSession()}
              >
                <Copy className="mr-1.5 size-3.5" /> 克隆当前会话
                <span className="ml-auto text-caption text-muted-foreground">{sessionAction === 'clone' ? '克隆中…' : '保留全部历史'}</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="mb-2 w-full justify-start"
                disabled={!sessionId || sessionAction !== null}
                onClick={() => void exportCurrentSession('html')}
              >
                <FileDown className="mr-1.5 size-3.5" /> 导出 HTML
                <span className="ml-auto text-caption text-muted-foreground">{sessionAction === 'html' ? '导出中…' : '适合阅读'}</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="mb-2 w-full justify-start"
                disabled={!sessionId || sessionAction !== null}
                onClick={() => void exportCurrentSession('jsonl')}
              >
                <FileDown className="mr-1.5 size-3.5" /> 导出 JSONL
                <span className="ml-auto text-caption text-muted-foreground">{sessionAction === 'jsonl' ? '导出中…' : '可再导入'}</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="mb-2 w-full justify-start"
                disabled={!sessionId || sessionAction !== null}
                onClick={() => void loadSessionStats()}
              >
                <BarChart3 className="mr-1.5 size-3.5" /> 全量 entry 统计
                <span className="ml-auto text-caption text-muted-foreground">{sessionAction === 'stats' ? '读取中…' : sessionStats ? '刷新' : '查看'}</span>
              </Button>
              {sessionStats && (
                <pre className="mb-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-muted/40 p-2 font-mono text-micro text-muted-foreground">
                  {JSON.stringify(sessionStats, null, 2)}
                </pre>
              )}
              {/* RELOAD-001：装了新技能/扩展、放了新提示词模板后，不必重建会话。 */}
              <Button
                variant="outline"
                size="sm"
                className="mb-2 w-full justify-start"
                disabled={!sessionId}
                onClick={async () => {
                  if (!sessionId) return
                  try {
                    const r = await api.reloadSessionResources(sessionId)
                    showToast(`已重新加载：${r.templates} 个模板、${r.tools} 个工具`, 'info')
                    setMoreMenuOpen(false)
                  } catch (e) {
                    showToast(`重载失败：${e instanceof Error ? e.message : String(e)}`, 'error')
                  }
                }}
              >
                <RotateCcw className="mr-1.5 size-3.5" /> 重新加载技能与模板
              </Button>
              <Button variant="outline" size="sm" className="mb-2 w-full justify-start" onClick={() => setModelSettingsOpen((v) => !v)}>
                模型参数 <span className="ml-auto text-caption text-muted-foreground">{modelSettingsOpen ? '收起' : '展开'}</span>
              </Button>
              {modelSettingsOpen && <ModelSettings />}
              {taskTrackerData && <div className="mb-2 border-l-2 border-[var(--nd-rule-strong)] py-2 pl-3 font-mono text-micro text-muted-foreground">任务状态：{JSON.stringify(taskTrackerData).slice(0, 120)}</div>}
              <div className="flex items-center justify-between px-1 py-1.5 text-ui">
                <span>自动执行（策略内免确认）</span>
                <Switch checked={autoApprove} onCheckedChange={setAutoApprove} aria-label="自动执行" />
              </div>
              <Button variant="ghost" size="sm" className="w-full justify-start" onClick={() => setPrivateMode(!privateMode)}>
                私密模式 <span className="ml-auto">{privateMode ? '开' : '关'}</span>
              </Button>
              <div className="mt-2 border-t border-border pt-2">
                <PermissionModeControl sessionId={sessionId} />
              </div>
            </div>
          </Presence>
        </div>
      </SessionTabs>

      <div className="relative flex min-h-0 flex-1">
        <div className="conversation-layout flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={chatColumnRef} className="chat-column relative flex min-h-0 min-w-0 flex-1 flex-col" data-empty={!hasMessages} data-conversation-desk={kannaDesk || undefined}>
            <ConversationHeading sessionId={sessionId} show={!hasMessages} launching={launch.launching} kanna={kannaDesk} />
            {hasMessages && (
              <ChatWindow
                sessionId={sessionId}
                turns={turns}
                currentTurn={currentTurn}
                isStreaming={isStreaming}
                error={error}
                errorCategory={errorCategory}
                errorTraceId={errorTraceId}
                errorDiagnostic={errorDiagnostic}
                privateMode={privateMode}
                onAction={handleToolAction}
                onRetry={handleRetryLast}
                // 断线中断的轮次不会有 error 字段，靠这个入口给用户重试
                retryFailedVisible={connected && !isStreaming && failedTurnIndex != null}
                onRetryFailed={handleRetryLast}
                onDismissError={dismissError}
                onCite={(ref) => {
                  const sel = window.getSelection()?.toString().trim()
                  const preview = sel || ref.label
                  if (!preview) return
                  setQuotes((q) => (q.some((x) => x.preview === preview) ? q : [...q, { label: `引用 ${q.length + 1}`, preview }]))
                }}
                onPin={handlePin}
                onPlanRespond={handleToolAction}
                // 生成式界面的按钮点下去 = 一条真实用户消息。走 onSend 是为了
                // 复用同一条发送链路：流式守卫、看门狗、轮次落库、重连全部一致，
                // 不必为「从界面发消息」再写一套。
                onSendToChat={handleSendToChat}
                historyHasMore={historyHasMore}
                historyLoading={historyLoading}
                onLoadEarlier={loadEarlierHistory}
                dockedInteractionId={dockedInteractionId}
                dockedPlanId={dockedPlanId}
                onStoryboard={sessionId ? (seed) => setStoryboard({ sessionId, seed }) : undefined}
              />
            )}

            <div className="conversation-compose-area">
              {taskBrief && (
                <section aria-live="polite" className="mx-4 mb-3 max-h-[40dvh] shrink-0 overflow-y-auto border-l-2 border-brand bg-[var(--nd-paper)] py-3 pl-4 pr-3">
                  <div className="mb-2 flex items-center justify-between">
                    <div><span className="nd-eyebrow">需求确认</span><strong className="mt-0.5 block text-ui">把任务说清楚，Agent 才能一次做对</strong></div>
                    <Button variant="ghost" size="sm" onClick={cancelTaskBrief}>取消</Button>
                  </div>
                  {taskBrief.status === 'thinking' && <p className="flex items-center gap-2 text-ui text-muted-foreground"><Spinner /> 正在提取目标、约束和验收标准…</p>}
                  {taskBrief.status === 'clarify' && (
                    <div className="flex flex-col gap-2">
                      <p className="text-caption text-muted-foreground">当前执行准备度 {Math.round((taskBrief.confidence ?? 0.5) * 100)}%</p>
                      <ol className="list-decimal space-y-1 pl-5 text-ui">{taskBrief.questions?.map((q: string, i: number) => <li key={i}>{q}</li>)}</ol>
                      <textarea value={taskBriefAnswer} onChange={(e) => setTaskBriefAnswer(e.target.value)} rows={4} maxLength={4000} aria-label="回答需求确认问题" placeholder="按问题编号回答即可，也可以写成一段话" className="w-full border-x-0 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-2 text-ui outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-ring/35" />
                      <Button size="sm" disabled={!taskBriefAnswer.trim()} onClick={submitTaskBriefAnswer}>继续对齐 →</Button>
                    </div>
                  )}
                  {taskBrief.status === 'ready' && (
                    <div className="flex flex-col gap-2">
                      <p className="text-caption text-muted-foreground">执行准备度 {Math.round((taskBrief.confidence ?? 0.9) * 100)}%</p>
                      <textarea value={taskBriefPrompt} onChange={(e) => setTaskBriefPrompt(e.target.value)} rows={6} maxLength={20000} aria-label="确认后的执行指令" className="w-full border-x-0 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-2 text-ui outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-ring/35" />
                      <Button size="sm" disabled={!taskBriefPrompt.trim()} onClick={() => executeTaskBrief(taskBriefPrompt.trim())}>确认并开始执行 →</Button>
                    </div>
                  )}
                  {taskBrief.status === 'fallback' && (
                    <div className="flex flex-col gap-2"><p className="text-ui text-destructive">需求对齐暂不可用：{taskBrief.error || '模型没有生成有效指令'}</p><Button size="sm" onClick={() => executeTaskBrief(undefined, true)}>使用原始请求执行</Button></div>
                  )}
                </section>
              )}

              {/* 断线提示必须与 hasMessages 无关：欢迎屏原来什么都不显示，
                  用户只看到输入框变灰，还以为是自己点错了。 */}
              {foreignTurnActive && (
                <div
                  role="status"
                  data-slot="foreign-turn-notice"
                  className="mx-4 mb-2 flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-caption text-muted-foreground"
                >
                  <StatusDot tone="primary" pulse />
                  <span className="min-w-0 font-mono text-micro">另一个窗口正在这个会话里生成回复，完成后会自动同步到这里</span>
                  {/* 停止是会话级的：另一个窗口发起的那一轮，这里也应该停得掉
                      （真机验过 cancel 对非发起方同样生效，provider 流会被真的中止）。 */}
                  <button
                    type="button"
                    onClick={stopCurrent}
                    data-slot="foreign-turn-stop"
                    className="shrink-0 rounded-sm font-mono text-micro underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/55"
                  >
                    停止生成
                  </button>
                </div>
              )}

              <ConnectionNoticeBar
                connected={connected}
                attempts={reconnectAttempts}
                disconnectedAt={disconnectedAt}
                exhausted={reconnectExhausted}
                onRetry={reconnect}
              />

              <ExtensionUiChrome sessionId={sessionId} placement="above" />

              {isSubagent
                ? <div className="flex items-center justify-center gap-1.5 border-t border-[var(--nd-rule)] py-3 font-mono text-micro text-muted-foreground"><Lock className="size-3" />子 Agent 会话 — 只读</div>
                : (
                  <>
                    {!dockActive && (
                      <NextPromptChips
                        state={channel?.nextPrompts ?? null}
                        onPick={pickNextPrompt}
                        onRevise={reviseTask}
                      />
                    )}
                    {frontend === 'kanna' && (
                      <PendingInteractionDock
                        key={sessionId}
                        interactions={pendingInteractions}
                        plan={pendingPlan}
                        onAction={handleToolAction}
                        onPlanRespond={handleToolAction}
                      />
                    )}
                    <ChatInput
                      sessionId={sessionId}
                      isStreaming={isStreaming}
                      shellRunning={Boolean(shellRunning)}
                      connected={connected}
                      // 模型列表可能暂时为空（provider 刷新/插件重载），但已选中的
                      // provider/model 仍可发送；真正缺模型由 ChatInput 给出明确提示。
                      canSend={connected}
                      models={models}
                      initialProviderId={safeGetItem(SELECTED_PROVIDER_KEY) || ''}
                      initialModelName={safeGetItem(SELECTED_MODEL_KEY) || ''}
                      {...composerHandlers}
                      queued={queuedMessages}
                      onModelChange={setModelSelection}
                      draftEnabled={!privateMode}
                      landing={kannaDesk && !hasMessages}
                    />
                  </>
                )}

              <ExtensionUiChrome sessionId={sessionId} placement="below" />
            </div>
            <ConversationSuggestions sessionId={sessionId} show={!hasMessages && !isSubagent} launching={launch.launching} desk={kannaDesk} onStart={handleQuickStart} />
          </div>
        </div>

        <WorkbenchHost isOpen={workbenchOpen} onArtifactAction={handleArtifactAction} allTurns={allTurns} sessionId={sessionId} taskTrackerData={taskTrackerData} goalState={goalState} onDecisionAction={handleDecisionAction} />

        {/* EXT-UI-001：pi 扩展的 ctx.ui 对话框。全局模态——不属于某一轮对话，
            所以挂在这里而不是 ChatWindow 里（回合切换不该把它清掉）。 */}
        <ExtensionPromptDialog onReply={sendExtensionUiResponse} />

        {/* TREE-001..003：pi 的会话树。切回某处后刷新消息；分叉后切到新会话。 */}
        <SessionTreeDialog
          sessionId={sessionId ?? ''}
          open={treeOpen}
          onClose={() => setTreeOpen(false)}
          onNavigated={() => void reloadTurnsFromBackend()}
          onForked={(newId) => { setTreeOpen(false); void switchSession(newId) }}
        />
        {storyboard && (
          <Suspense fallback={null}>
            <ConversationStoryboard
              key={storyboard.sessionId}
              sessionId={storyboard.sessionId}
              seed={storyboard.seed}
              cwd={sessions.find((session) => session.session_id === storyboard.sessionId)?.cwd}
              sourceBusy={isStreaming || foreignTurnActive}
              onClose={() => setStoryboard(null)}
              openSession={async (id) => {
                await switchSession(id)
                return useSessionStore.getState().sessionId === id
              }}
              onCreated={() => { void refreshSessions() }}
            />
          </Suspense>
        )}
      </div>
    </div>
  )
}
