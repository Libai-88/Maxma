import { lazy, memo, Suspense, useEffect, useId, useMemo, useRef, useState, useCallback, useLayoutEffect, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ArrowDown, Copy, Film, Pencil, Pin, RefreshCw, Undo2, Volume2, Square, MessageSquareQuote } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { shallow } from 'zustand/shallow'
import { Button } from '@/components/ui/button'
import type { Step } from '@/components/ui/tool-steps'
import { TaskNotice, type Notice } from '@/components/ui/task-notice'
import { ModelFallbackNotice, readModelFallback, type ModelFallbackData } from '@/components/chat/ModelFallbackNotice'
import { safeCopyText } from '@/lib/clipboard'
import { useTtsRuntime, stopSpeaking, speakText } from '@/hooks/useTts'
import { useSetting } from '@/hooks/useSetting'
import { chatSessionAliveCache, type ScrollAnchor } from '@/hooks/sessionAliveCache'
import { findTurnAtLine } from '@/lib/conversationScroll'
import type { StoryboardSeed } from '@/lib/conversationStoryboard'
import type { ChatTurn, ToolCall, TurnEvent } from '@/types'
import type { ParsedRef } from '@/utils/references'
import { cn } from '@/lib/utils'
import { StickerRichText } from '@/components/common/StickerRichText'
import { AssistantPortrait } from '@/components/common/AssistantPortrait'
import { hasGenUiSegment } from '@/genui/segments'
import { Sticker } from '@/components/common/Sticker'
import { HistoryImage } from '@/components/chat/HistoryImage'
import { useFrontendStore } from '@/stores/frontend'
import { ActivityGroup } from '@/components/chat/ActivityGroup'
import { groupTurnActivity } from '@/lib/turnActivity'
import { AskUserBlock, CopyButton, PlanCardView, toolToStep } from './ChatTurnParts'
import { ResumeHint } from './ResumeHint'
import { GenerationStatus, InterruptedReply, generationStage, readTurnReply } from './GenerationFeedback'
import { TurnReceipt } from './TurnReceipt'
import { ConversationRoute } from './ConversationRoute'

// 生成式 UI 渲染器与库（zod + OpenUI）只在正文出现 openui 围栏时加载。
const ChatGenUiBlock = lazy(() => import('@/genui/ChatGenUiBlock').then((module) => ({ default: module.ChatGenUiBlock })))

/**
 * 空回复占位文案（PLACEHOLDER-QUIET-001）。
 *
 * 这些句子是系统写的，不是模型说的。此前它们和正文同样式渲染（"Maxma" 署名 +
 * 正文大小），读起来像模型真的回了一句"这一轮处理未生成文字回复"，很怪。
 * 这里统一降权成提示行。
 */
const EMPTY_ANSWER_PLACEHOLDERS = new Set([
  '（这一轮处理未生成文字回复，请查看工具执行结果或重新提问。）',
  '（本轮没有生成回复内容，请重试或换一种问法）',
])

export interface ChatWindowProps {
  /** 当前会话 id：只用来按会话记/还滚动位置，其余渲染不依赖它。 */
  sessionId?: string
  turns: ChatTurn[]
  currentTurn: ChatTurn | null
  isStreaming: boolean
  error: string | null
  errorCategory: 'user_error' | 'tool_error' | 'system_error' | 'rate_limit' | 'cancelled' | null
  errorTraceId: string | null
  errorDiagnostic: Record<string, unknown> | null
  privateMode?: boolean
  onAction: (payload: { action: string; data?: unknown }) => void
  onRetry: () => void
  /**
   * 有一条未完成的轮次（断线中断/模型报错）时可以重试。
   * 与 error 横幅分开：断线中断不会产生 error 字段，横幅不出现，用户就没有重试入口。
   */
  retryFailedVisible?: boolean
  onRetryFailed?: () => void
  onDismissError: () => void
  onCite: (ref: ParsedRef) => void
  onPin: (payload: { type: 'code' | 'table' | 'summary'; title: string; content: string; sourceTool?: string }) => void
  onPlanRespond?: (payload: { action: string; data?: unknown }) => boolean | void
  /**
   * 生成式界面里的动作（`SendToChat` / `@ToAssistant`）落成一条真实的用户消息。
   * 返回 `false` 表示当前不能发送（未连接 / 正在生成），调用方负责提示。
   */
  onSendToChat?: (message: string) => boolean
  /** 后端仍有更早的历史分页（HISTORY-CURSOR-001）。 */
  historyHasMore?: boolean
  historyLoading?: boolean
  onLoadEarlier?: () => void | Promise<void>
  dockedInteractionId?: string | null
  dockedPlanId?: string | null
  onStoryboard?: (seed: StoryboardSeed) => void
}

type TurnActions = Pick<ChatWindowProps, 'onAction' | 'onCite' | 'onPin' | 'onSendToChat' | 'onPlanRespond'> & {
  onStoryboard?: (index: number) => void
}

function snapshotTurn(turn: ChatTurn) {
  // A completed turn can still be changed in place by delayed receipts or interactive tools.
  return {
    ...turn,
    eventCount: turn.events.length,
    dynamic: Boolean(turn.planCard || turn.memoryEvents?.length || turn.events.some((event) =>
      event.kind === 'tool' && (event.status === 'running' || event.interaction)
      || event.kind === 'system' && event.detail === 'shell_running')),
  }
}

const TurnBlock = memo(function TurnBlock({
  turn,
  index,
  isLast,
  live,
  inlineRetry,
  hideThinking,
  actions,
  dockedInteractionId,
  dockedPlanId,
}: {
  turn: ReturnType<typeof snapshotTurn>
  index: number
  isLast: boolean
  live: boolean
  inlineRetry: boolean
  /** hideThinkingBlock 设置：只隐藏思考块，becameAnswer 的答案正文不受影响。 */
  hideThinking: boolean
  actions: TurnActions
  dockedInteractionId?: string | null
  dockedPlanId?: string | null
}) {
  const { onCite, onPin, onSendToChat, onPlanRespond, onStoryboard } = actions
  const onAction: ChatWindowProps['onAction'] = (payload) => actions.onAction({
    ...payload,
    data: { ...((payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>), index },
  })
  const readSource = useId()
  const speaking = useTtsRuntime((s) => s.speaking)
  const readingThisReply = useTtsRuntime((s) => s.playingSource === readSource)
  const isKanna = useFrontendStore((state) => state.frontend === 'kanna')
  const activityGroups = groupTurnActivity(turn.events, { hideThinking })
  const stepsByEventIndex = new Map<number, Step>()
  let toolIndex = 0
  turn.events.forEach((event, eventIndex) => {
    if (event.kind !== 'tool') return
    stepsByEventIndex.set(eventIndex, toolToStep(event, turn.id, toolIndex))
    toolIndex += 1
  })
  const askBlocks = turn.events.filter((e) => e.kind === 'tool' && e.interaction) as ToolCall[]
  const systemEvents = turn.events.filter((e): e is Extract<TurnEvent, { kind: 'system' }> => e.kind === 'system')
  // 降级有自己的卡（结论/原渠道/原因 + 改用入口），不再往纯文本通知里塞；
  // 但旧会话里的事件没有结构化 data，读不出来就仍按原文显示，不能凭空吞掉。
  const fallbacks: ModelFallbackData[] = []
  const systemNotes: Notice[] = []
  systemEvents.forEach((e, i) => {
    const fallback = e.detail === 'model_fallback' ? readModelFallback(e.data) : null
    if (fallback) { fallbacks.push(fallback); return }
    systemNotes.push({
      id: `${turn.id}-sys-${i}`,
      title: e.content,
      status: e.detail === 'retry_start' || e.detail === 'context_compressing' ? 'failed' : 'completed',
    })
  })
  const { body: answerText, label: interruption } = readTurnReply(turn)
  // PLACEHOLDER-QUIET-001：系统写的占位句子降权成提示行，不占"模型回复"的位置。
  const placeholderAnswer = !!answerText && EMPTY_ANSWER_PLACEHOLDERS.has(answerText.trim())
  const planCard = turn.planCard

  return (
    <article
      data-message-id={turn.id}
      data-scroll-anchor={turn.userMessage ? 'true' : 'false'}
      className={cn('group/turn flex flex-col gap-2', !isLast && 'turn-virtual')}
      aria-label={turn.userMessage ? '对话轮次' : undefined}
      tabIndex={-1}
    >
      {turn.userMessage && (
        <div data-conversation-landmark="prompt" tabIndex={-1} className="flex items-start justify-end gap-2">
          {onStoryboard && !live && (
            <Button variant="ghost" size="icon-sm" aria-label="从此消息打开分镜" title="从此消息打开分镜" onClick={() => onStoryboard(index)} className="shrink-0 opacity-0 group-hover/turn:opacity-100 focus-visible:opacity-100 max-sm:opacity-100">
              <Film />
            </Button>
          )}
          <div
            className={cn(
              'max-w-[78%] break-words rounded-lg border border-[var(--nd-rule)] px-4 py-3 text-body leading-relaxed text-foreground',
              isKanna ? 'kanna-user-bubble bg-[var(--nd-paper)] py-2.5' : 'bg-[var(--nd-paper-raised)]',
              live && 'conversation-message-enter',
            )}
          >
            {!isKanna && <p className="nd-eyebrow mb-1.5">你</p>}
            <StickerRichText className="chat-prompt-text" content={turn.userMessage} markdown={false} />
            {turn.images && turn.images.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {turn.images.map((src, i) => (
                  <img
                    key={`${turn.id}-image-${i}`}
                    src={src}
                    alt="随消息发送的图片"
                    loading="lazy"
                    className="max-h-56 max-w-full rounded-md border border-[var(--nd-rule)] object-contain"
                  />
                ))}
              </div>
            )}
            {turn.imageRefs && turn.imageRefs.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {turn.imageRefs.map((ref, i) => (
                  <HistoryImage key={`${turn.id}-image-ref-${ref.message}-${ref.block}-${i}`} imageRef={ref} />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {activityGroups.map((group) => (
        <div key={group.id} data-conversation-landmark="activity" tabIndex={-1} className="max-w-full">
          <ActivityGroup group={group} stepsByEventIndex={stepsByEventIndex} />
        </div>
      ))}

      {askBlocks.map((tc) => tc.interaction && (
        <div
          key={tc.interaction.interactionId}
          data-conversation-landmark={tc.interaction.mode === 'approval' ? 'approval' : undefined}
          tabIndex={tc.interaction.mode === 'approval' ? -1 : undefined}
        >
          <AskUserBlock
            interaction={tc.interaction}
            onAction={onAction}
            docked={isKanna && tc.interaction.interactionId === dockedInteractionId}
            compactReceipt={isKanna}
          />
        </div>
      ))}

      {fallbacks.map((fb, i) => (
        <ModelFallbackNotice key={`${turn.id}-fallback-${i}`} data={fb} />
      ))}

      {systemNotes.length > 0 && <TaskNotice notices={systemNotes} />}

      {planCard && (
        <div data-conversation-landmark="plan" tabIndex={-1}>
          <PlanCardView
            plan={planCard}
            onRespond={onPlanRespond}
            docked={isKanna && planCard.planId === dockedPlanId}
            compactReceipt={isKanna}
          />
        </div>
      )}

      {turn.memoryEvents && turn.memoryEvents.length > 0 && (
        <TaskNotice notices={turn.memoryEvents.map((m, i) => ({ id: `${turn.id}-mem-${i}`, title: `记忆：${m.name}`, status: m.status === 'error' ? 'failed' : 'completed', note: m.status === 'running' ? '处理中' : undefined }))} />
      )}

      {answerText && placeholderAnswer && (
        <div data-conversation-landmark="reply" tabIndex={-1} className="flex w-full max-w-[92%] items-center gap-2 border-t border-[var(--nd-rule)] pt-2">
          <p data-slot="turn-placeholder" className="min-w-0 text-caption text-muted-foreground">{answerText}</p>
          {isLast && (
            <Button variant="ghost" size="sm" onClick={() => onAction({ action: 'regenerate', data: { index: -1 } })}>
              重试
            </Button>
          )}
        </div>
      )}

      {answerText && !placeholderAnswer && (
        <div
          data-conversation-landmark="reply"
          tabIndex={-1}
          className={cn(
            'group/answer flex w-full min-w-0 flex-col',
            isKanna ? 'kanna-answer gap-1.5' : 'gap-2 border-t border-[var(--nd-rule)] pt-2',
          )}
        >
          <div className={cn('reply-masthead', !isKanna && 'reply-masthead--plain')}>
            <AssistantPortrait expression={readingThisReply ? 'speaking' : 'still'} />
            <span className={isKanna ? undefined : 'nd-eyebrow'}>Maxma</span>
          </div>
          <div className={cn('chat-answer-prose nd-prose text-body leading-relaxed', live && 'conversation-answer-enter')}>
            {hasGenUiSegment(answerText) ? (
              <Suspense fallback={null}>
                <ChatGenUiBlock content={answerText} streaming={live && !turn.finalAnswer} onSendToChat={onSendToChat} />
              </Suspense>
            ) : (
              <StickerRichText content={answerText} streaming={live && !turn.finalAnswer} blockMarkdown />
            )}
          </div>
          {turn.stickerUrl && <Sticker src={turn.stickerUrl} className="mt-1" />}
          <div className="flex min-h-7 w-full flex-wrap items-center gap-x-2 gap-y-1">
            <div
              className={cn(
                'flex items-center gap-0.5 transition-opacity duration-fast ease-standard group-hover/answer:opacity-100 focus-within:opacity-100 max-sm:opacity-100',
                isLast ? 'opacity-65' : 'opacity-0',
              )}
            >
              <CopyButton text={answerText} />
              {isLast && (!interruption || turn.cancelled) && (
                <Button variant="ghost" size="icon-sm" aria-label="重新生成" onClick={() => onAction({ action: 'regenerate', data: { index: -1 } })}>
                  <RefreshCw />
                </Button>
              )}
            </div>
            <span
              className="flex items-center gap-0.5 opacity-0 transition-opacity duration-fast ease-standard group-hover/answer:opacity-100 focus-within:opacity-100 max-sm:opacity-100"
            >
              <Button
                variant="ghost" size="icon-sm" aria-label={speaking ? '停止朗读' : '朗读回复'}
                onClick={() => { if (speaking) stopSpeaking(); else void speakText(answerText, readSource) }}
              >
                {speaking ? <Square /> : <Volume2 />}
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label="引用选中" onClick={() => onCite({ type: 'selection', label: '对话引用', preview: answerText } as ParsedRef)}>
                <MessageSquareQuote />
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label="置顶到工作台" onClick={() => onPin({ type: 'summary', title: turn.userMessage.slice(0, 30) || '回复', content: answerText })}>
                <Pin />
              </Button>
              <Button
                variant="ghost" size="icon-sm" aria-label="回退到本轮之前" title="回退到本轮之前（仅撤回对话消息，不回滚磁盘文件）"
                onClick={() => onAction({ action: 'rollback_before_turn', data: {} })}
              >
                <Undo2 />
              </Button>
              {isLast && (
                <Button variant="ghost" size="icon-sm" aria-label="编辑并重发" onClick={() => onAction({ action: 'edit_resend', data: { index: -1 } })}>
                  <Pencil />
                </Button>
              )}
            </span>
            {turn.usage && <TurnReceipt usage={turn.usage} />}
          </div>
        </div>
      )}
      {interruption && (
        <InterruptedReply label={interruption} cancelled={turn.cancelled} hasReply={Boolean(answerText && !placeholderAnswer)}>
          {inlineRetry && !turn.cancelled && (
            <Button variant="ghost" size="xs" onClick={() => onAction({ action: 'regenerate', data: { index: -1 } })}>
              重试这条
            </Button>
          )}
        </InterruptedReply>
      )}
    </article>
  )
}, (prev, next) => {
  if (prev.live || next.live || prev.turn.dynamic || next.turn.dynamic) return false
  const { turn: previousTurn, ...previousProps } = prev
  const { turn: nextTurn, ...nextProps } = next
  return shallow(previousProps, nextProps) && shallow(previousTurn, nextTurn)
})

const bottomOf = (el: HTMLElement) => Math.max(0, el.scrollHeight - el.clientHeight)

/** 取当前视口顶部第一条可见消息，作为切换会话后恢复阅读位置的锚点。 */
function readScrollAnchor(el: HTMLDivElement, items: readonly HTMLElement[]): ScrollAnchor | null {
  const viewportTop = el.getBoundingClientRect().top
  const index = findTurnAtLine(items, viewportTop + 1)
  const item = items[index]
  const id = item?.dataset.messageId
  if (!id) return null
  return {
    id,
    offset: item.getBoundingClientRect().top - viewportTop,
    fromEnd: items.length - 1 - index,
  }
}

/** 对话窗口：轮次渲染 + 错误横幅 + 自动滚动/跳到最新。 */
export function ChatWindow(props: ChatWindowProps) {
  const { sessionId, turns, currentTurn, isStreaming, error, errorCategory, errorTraceId, onRetry, onDismissError, retryFailedVisible, onRetryFailed, historyHasMore, historyLoading, onLoadEarlier, dockedInteractionId, dockedPlanId } = props
  const navigate = useNavigate()
  const hideThinking = useSetting('hideThinkingBlock', false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const turnNodesRef = useRef<readonly HTMLElement[]>([])
  const pinnedRef = useRef(true)
  const scrollRaf = useRef(0)
  const followFrame = useRef(0)
  const followedTop = useRef<number | null>(null)
  const [pinned, setPinned] = useState(true)
  const merged = useMemo(() => [...turns, ...(currentTurn ? [currentTurn] : [])], [turns, currentTurn])
  const latest = useRef({ props, merged })
  latest.current = { props, merged }
  const canSendToChat = Boolean(props.onSendToChat)
  const canRespondToPlan = Boolean(props.onPlanRespond)
  const canOpenStoryboard = Boolean(props.onStoryboard)
  const turnActions = useMemo<TurnActions>(() => ({
    onAction: (payload) => latest.current.props.onAction(payload),
    onCite: (ref) => latest.current.props.onCite(ref),
    onPin: (payload) => latest.current.props.onPin(payload),
    onSendToChat: canSendToChat ? (message) => latest.current.props.onSendToChat?.(message) ?? false : undefined,
    onPlanRespond: canRespondToPlan ? (payload) => latest.current.props.onPlanRespond?.(payload) : undefined,
    onStoryboard: canOpenStoryboard ? (index) => {
      const { merged, props } = latest.current
      const turn = merged[index]
      if (turn) props.onStoryboard?.({
        text: turn.userMessage,
        laterPrompts: merged.slice(index + 1).filter((item) => item.userMessage).length,
      })
    } : undefined,
  }), [canSendToChat, canRespondToPlan, canOpenStoryboard])

  useLayoutEffect(() => {
    const content = contentRef.current
    turnNodesRef.current = content ? Array.from(content.querySelectorAll<HTMLElement>(':scope > [data-message-id]')) : []
  }, [merged])
  /** 离开底部那一刻的条数。之后变多，说明脚下还有用户没看见的内容。 */
  const leftAtRef = useRef(merged.length)
  const setFollowing = useCallback((next: boolean) => {
    pinnedRef.current = next
    setPinned(next)
  }, [])
  /** 待落位的视口：切会话时登记，按锚点消息恢复，静态像素位置仅作回退。 */
  const restoreRef = useRef<{ sid: string; top: number | null; anchor: ScrollAnchor | null; deadline: number } | null>(null)
  const [resumedReading, setResumedReading] = useState(false)
  const clearReadingHint = useCallback(() => setResumedReading(false), [])
  /** 跟随 effect 认一下当前会话：切换那一拍由恢复逻辑定位，不要抢着贴底。 */
  const followedSidRef = useRef<string | undefined>(undefined)
  /** 恢复刚落地：同一次提交里的跟随 effect 要让位一帧。 */
  const justRestoredRef = useRef(false)
  /** 会话切换后等待缓存位置落地的超时守卫，保证隐藏态一定会解除。 */
  const pendingScrollTimerRef = useRef<number | null>(null)

  const stopGlide = useCallback(() => {
    cancelAnimationFrame(followFrame.current)
    followFrame.current = 0
    cancelAnimationFrame(scrollRaf.current)
    scrollRaf.current = 0
    followedTop.current = null
  }, [])

  useLayoutEffect(() => {
    stopGlide()
    if (pendingScrollTimerRef.current !== null) {
      window.clearTimeout(pendingScrollTimerRef.current)
      pendingScrollTimerRef.current = null
    }
    const el = scrollRef.current
    setFollowing(true)
    setResumedReading(false)
    if (!sessionId) {
      restoreRef.current = null
      el?.removeAttribute('data-pending-scroll')
      return
    }
    const saved = chatSessionAliveCache.restoreViewport(sessionId)
    restoreRef.current = {
      sid: sessionId,
      top: saved?.scrollTop ?? null,
      anchor: saved?.anchor ?? null,
      deadline: Date.now() + 1500,
    }
    followedSidRef.current = undefined
    const shouldHide = Boolean(restoreRef.current.anchor) || (restoreRef.current.top !== null && restoreRef.current.top > 0)
    if (el) {
      if (shouldHide) el.setAttribute('data-pending-scroll', 'true')
      else el.removeAttribute('data-pending-scroll')
    }
    if (shouldHide) {
      pendingScrollTimerRef.current = window.setTimeout(() => {
        pendingScrollTimerRef.current = null
        if (restoreRef.current?.sid === sessionId) restoreRef.current = null
        scrollRef.current?.removeAttribute('data-pending-scroll')
      }, 1500)
    }
    return stopGlide
  }, [sessionId, setFollowing, stopGlide])

  useEffect(() => () => {
    if (pendingScrollTimerRef.current !== null) window.clearTimeout(pendingScrollTimerRef.current)
  }, [])

  /**
   * 落位。为什么不一次性写 scrollTop：冷会话的轮次是异步到齐的，
   * 此刻 scrollHeight 还很小，直接写会被浏览器钳到 0——那正是"切回来跑到顶上"的成因。
   * 所以等内容长到够长（或超时）再落，且只在确实到位后清账。
   */
  useLayoutEffect(() => {
    const pending = restoreRef.current
    if (!pending || pending.sid !== sessionId) return
    const el = scrollRef.current
    if (!el) return
    if (Date.now() > pending.deadline) {
      restoreRef.current = null
      el.removeAttribute('data-pending-scroll')
      return
    }
    if (merged.length === 0) return
    const finishRestore = () => {
      restoreRef.current = null
      el.removeAttribute('data-pending-scroll')
      if (pendingScrollTimerRef.current !== null) {
        window.clearTimeout(pendingScrollTimerRef.current)
        pendingScrollTimerRef.current = null
      }
    }
    if (pending.anchor) {
      const items = turnNodesRef.current
      const byId = items.find((item) => item.dataset.messageId === pending.anchor?.id)
      const fallbackIndex = items.length - 1 - pending.anchor.fromEnd
      const target = byId ?? (fallbackIndex >= 0 && fallbackIndex < items.length ? items[fallbackIndex] : undefined)
      if (target) {
        const targetOffset = target.getBoundingClientRect().top - el.getBoundingClientRect().top
        const max = el.scrollHeight - el.clientHeight
        el.scrollTop = Math.max(0, Math.min(max, el.scrollTop + targetOffset - pending.anchor.offset))
        setFollowing(max - el.scrollTop <= 2)
        if (byId && max - el.scrollTop > 2) {
          const offset = byId.getBoundingClientRect().top - el.getBoundingClientRect().top
          setResumedReading(Math.abs(offset - pending.anchor.offset) <= 2)
        }
        justRestoredRef.current = true
        finishRestore()
        return
      }
    }
    if (pending.top === null || pending.top <= 0) {
      el.scrollTop = el.scrollHeight
      setFollowing(true)
      justRestoredRef.current = true
      finishRestore()
      return
    }
    const max = el.scrollHeight - el.clientHeight
    if (max + 8 < pending.top) {
      return
    }
    el.scrollTop = Math.min(pending.top, max)
    setFollowing(max - el.scrollTop <= 2)
    justRestoredRef.current = true
    if (Math.abs(el.scrollTop - pending.top) <= 8) {
      if (!pending.anchor && el.scrollTop > 0 && max - el.scrollTop > 2) setResumedReading(true)
      finishRestore()
    }
  }, [sessionId, merged.length, setFollowing])

  const glideToBottom = useCallback((el: HTMLDivElement) => {
    if (followFrame.current || restoreRef.current) return
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    let previousTime: number | undefined
    const step = (time: number) => {
      followFrame.current = 0
      if (!pinnedRef.current || restoreRef.current) return
      const bottom = bottomOf(el)
      const top = el.scrollTop
      const gap = bottom - top
      if (gap <= 2 || gap > 1200 || preference.matches) {
        if (gap > 0) {
          el.scrollTop = bottom
          followedTop.current = bottom
        }
        if (sessionId) chatSessionAliveCache.rememberScroll(sessionId, 0, null)
        return
      }
      const elapsed = previousTime === undefined ? 16 : Math.max(1, time - previousTime)
      previousTime = time
      // Time-based damping keeps the same feel on 60 Hz and high-refresh displays.
      const next = top + Math.max(1, gap * -Math.expm1(-elapsed / 44))
      el.scrollTop = next
      followedTop.current = next
      followFrame.current = requestAnimationFrame(step)
    }
    followFrame.current = requestAnimationFrame(step)
  }, [sessionId])

  // 流式跟随：仅当用户停在底部时自动滚
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    // 刚恢复过视口：这一拍不能再用旧会话的 pinned 抢着贴底。
    if (justRestoredRef.current) { justRestoredRef.current = false; return }
    // 切会话的第一拍同样让位给恢复逻辑（冷会话还要等轮次到齐）。
    if (followedSidRef.current !== sessionId) { followedSidRef.current = sessionId; return }
    if (pinnedRef.current) glideToBottom(el)
  }, [merged.length, currentTurn?.events.length, currentTurn?.finalAnswer, glideToBottom, sessionId])

  // token 增长不一定改变 merged/events 引用：内容高度变化时再校正一次，替代 500ms 轮询。
  useEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) glideToBottom(el)
    })
    observer.observe(content)
    observer.observe(el)
    return () => observer.disconnect()
  }, [glideToBottom])

  const onScroll = () => {
    if (followFrame.current || scrollRaf.current || restoreRef.current) return
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0
      const el = scrollRef.current
      if (!el || followFrame.current || restoreRef.current) return
      const top = el.scrollTop
      // A scroll event from our last write can arrive after new tokens have
      // moved the bottom. Compare the position written, not the new gap.
      if (followedTop.current !== null && Math.abs(top - followedTop.current) <= 1) return
      followedTop.current = null
      const atBottom = bottomOf(el) - top <= 2
      if (pinnedRef.current && !atBottom) leftAtRef.current = merged.length
      setFollowing(atBottom)
      if (sessionId) {
        chatSessionAliveCache.rememberScroll(sessionId, atBottom ? 0 : top, atBottom ? null : readScrollAnchor(el, turnNodesRef.current))
      }
    })
  }

  const jumpToLatest = () => {
    setResumedReading(false)
    const el = scrollRef.current
    restoreRef.current = null
    if (!el) return
    el.removeAttribute('data-pending-scroll')
    setFollowing(true)
    el.focus({ preventScroll: true })
    glideToBottom(el)
  }

  const releaseFollow = useCallback(() => {
    setResumedReading(false)
    if (pinnedRef.current) leftAtRef.current = merged.length
    stopGlide()
    restoreRef.current = null
    scrollRef.current?.removeAttribute('data-pending-scroll')
    setFollowing(false)
  }, [merged.length, setFollowing, stopGlide])

  const handleScrollKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const el = scrollRef.current
    if (!el || el.scrollHeight <= el.clientHeight) return
    const target = event.target as HTMLElement | null
    if (target && target !== el) {
      if (target.closest('input, textarea, select, button, a, summary, [contenteditable="true"], [role="button"], [role="textbox"]')) return
    }
    const page = Math.max(160, Math.round(el.clientHeight * 0.85))
    const line = 96
    let next: number | null = null
    switch (event.key) {
      case 'ArrowUp':
        next = el.scrollTop - line
        break
      case 'ArrowDown':
        next = el.scrollTop + line
        break
      case 'PageUp':
        next = el.scrollTop - page
        break
      case 'PageDown':
        next = el.scrollTop + page
        break
      case ' ':
      case 'Spacebar':
        next = el.scrollTop + (event.shiftKey ? -page : page)
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = el.scrollHeight
        break
      default:
        return
    }
    event.preventDefault()
    const bottom = bottomOf(el)
    if (next >= bottom) {
      jumpToLatest()
    } else {
      releaseFollow()
      el.scrollTop = Math.max(0, next)
    }
  }

  const handleLoadEarlier = async () => {
    const el = scrollRef.current
    if (!el || !onLoadEarlier || historyLoading) return
    // 先记第一条可见消息及其在视口内的位置；重建后按同一消息恢复。
    // 轮次 id 在完整重建时会重排，因此再记一个“距末尾第几条”作为稳定回退。
    const items = turnNodesRef.current
    const viewportTop = el.getBoundingClientRect().top
    const visibleIndex = findTurnAtLine(items, viewportTop + 1)
    const anchorIndex = visibleIndex >= 0 ? visibleIndex : 0
    const anchor = items[anchorIndex]
    const anchorId = anchor?.dataset.messageId ?? null
    const anchorOffset = anchor ? anchor.getBoundingClientRect().top - viewportTop : 0
    const fromEnd = items.length > 0 ? items.length - 1 - anchorIndex : 0
    // 回退方案：记录距底部距离，用户仍停在原来读到的那一条。
    const fromBottom = el.scrollHeight - el.scrollTop
    await onLoadEarlier()
    const restore = () => {
      const next = scrollRef.current
      if (!next || latest.current.props.sessionId !== sessionId) return
      const nextItems = turnNodesRef.current
      const byId = anchorId ? nextItems.find((item) => item.dataset.messageId === anchorId) : undefined
      const fallbackIndex = nextItems.length - 1 - fromEnd
      const target = byId ?? (fallbackIndex >= 0 ? nextItems[fallbackIndex] : undefined)
      if (target) {
        const delta = target.getBoundingClientRect().top - next.getBoundingClientRect().top - anchorOffset
        next.scrollTop = Math.max(0, next.scrollTop + delta)
      } else {
        next.scrollTop = Math.max(0, next.scrollHeight - fromBottom)
      }
    }
    requestAnimationFrame(() => requestAnimationFrame(restore))
  }

  const errCls = errorCategory === 'rate_limit'
    ? 'border-destructive/40 bg-destructive/10 text-destructive'
    : 'border-destructive/40 bg-destructive/10 text-destructive'
  const showGeneration = isStreaming && !currentTurn?.finalAnswer

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onKeyDown={handleScrollKeyDown}
        onWheel={(event) => {
          if (event.ctrlKey || event.deltaY === 0) return
          const el = event.currentTarget
          if (bottomOf(el) > 0 && (event.deltaY < 0 || followFrame.current)) releaseFollow()
        }}
        onTouchMove={(event) => {
          if (followFrame.current && bottomOf(event.currentTarget) > 0) releaseFollow()
        }}
        onPointerDown={(event) => {
          const el = event.currentTarget
          if (event.target === el && el.offsetWidth > el.clientWidth && event.clientX >= el.getBoundingClientRect().left + el.clientWidth) {
            releaseFollow()
          }
        }}
        className="app-scroll chat-scroll px-4 py-4"
        role="log"
        tabIndex={0}
        aria-label="对话消息"
        aria-relevant="additions"
      >
        <div ref={contentRef} className="chat-thread mx-auto flex w-full flex-col gap-6">
          {historyHasMore && (
            <div className="flex justify-center">
              <Button
                variant="ghost"
                size="sm"
                disabled={historyLoading}
                onClick={() => void handleLoadEarlier()}
              >
                {historyLoading ? '正在加载更早的消息…' : '加载更早的消息'}
              </Button>
            </div>
          )}
          {merged.map((turn, i) => (
            <TurnBlock
              key={turn.id}
              turn={snapshotTurn(turn)}
              index={i}
              isLast={i === merged.length - 1}
              live={turn.id === currentTurn?.id}
              inlineRetry={i === merged.length - 1 && !isStreaming && !error && !(retryFailedVisible && onRetryFailed)}
              hideThinking={hideThinking}
              actions={turnActions}
              dockedInteractionId={dockedInteractionId}
              dockedPlanId={dockedPlanId}
            />
          ))}
          {showGeneration && (
            <GenerationStatus key={sessionId} stage={generationStage(currentTurn?.events ?? [], currentTurn?.planCard?.status === 'pending')} />
          )}
        </div>
      </div>

      <ConversationRoute turns={merged} sessionId={sessionId} scrollRef={scrollRef} turnNodesRef={turnNodesRef} onNavigate={releaseFollow} />

      {!pinned && (() => {
        // 光有个箭头，用户不知道"下面到底有没有新东西"：自己在看历史、模型
        // 还在写，此时按下去可能只是回到一段没变化的旧位置。有新增才点一颗点。
        const unseen = merged.length > leftAtRef.current || Boolean(isStreaming)
        return (
          <div className={resumedReading
            ? 'flex shrink-0 flex-wrap items-center justify-center gap-2 px-3 pb-2'
            : 'absolute bottom-4 left-1/2 -translate-x-1/2'}
          >
            {resumedReading && (
              <ResumeHint key={sessionId} kind="reading" onExpire={clearReadingHint} />
            )}
            <Button
              variant="outline"
              size="sm"
              className="conversation-return relative gap-1.5 rounded-full bg-popover px-3 text-caption elev-1"
              onClick={jumpToLatest}
              aria-label={unseen ? '跳到最新（有新内容）' : '跳到最新'}
              data-unseen={unseen ? 'true' : undefined}
            >
              <ArrowDown aria-hidden />
              {unseen ? '查看新内容' : '回到最新'}
              {unseen && (
                <span aria-hidden className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-[var(--brand)] ring-2 ring-background" />
              )}
            </Button>
          </div>
        )
      })()}

      {!error && retryFailedVisible && onRetryFailed && (
        <div
          data-slot="retry-failed-turn"
          className="mx-4 mb-3 flex items-center gap-2 border-l-2 border-[var(--nd-rule-strong)] px-3 py-2 text-caption text-muted-foreground"
        >
          <span className="min-w-0">这条回复还可以重试。</span>
          <Button variant="outline" size="sm" onClick={onRetryFailed}>重试上一条</Button>
        </div>
      )}

      {error && (
        <div role="alert" className={cn('mx-4 mb-3 flex items-start justify-between gap-3 border-l-2 p-3 font-mono text-micro', errCls)}>
          <div className="min-w-0">
            <p className="font-sans text-meta">{error}</p>
            {errorTraceId && <p className="mt-1 text-micro opacity-70">trace: {errorTraceId}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="outline" size="sm" onClick={onRetry}>重试</Button>
            <Button variant="ghost" size="sm" onClick={() => navigate('/providers')}>换渠道</Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="复制错误原因"
              title="复制错误原因"
              onClick={() => { void safeCopyText(errorTraceId ? `${error}\ntrace: ${errorTraceId}` : error) }}
            >
              <Copy />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="关闭错误" onClick={onDismissError}>✕</Button>
          </div>
        </div>
      )}

    </div>
  )
}
