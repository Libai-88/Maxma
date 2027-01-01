import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Composer } from '@/components/ui/composer'
import { Presence } from '@/components/ui/presence'
import { CollaborationControls, type CollaborationControlsProps } from './CollaborationControls'
import type { ModelInfo } from '@/types/chat'
import type { ParsedRef } from '@/utils/references'
import { safeCopyText } from '@/lib/clipboard'
import { readDraft, writeDraft } from '@/lib/composerDraft'
import { playInterfaceCue } from '@/lib/interfaceSounds'
import { api } from '@/api'
import { useSetting } from '@/hooks/useSetting'
import { Paperclip, Mic } from 'lucide-react'
import { StickerPicker, type Sticker as StickerItem } from '@/components/chat/StickerPicker'
import { StickerManagerDialog } from '@/components/chat/StickerManagerDialog'
import { useChatStore } from '@/stores/chat'
import { useExtensionUiStore } from '@/stores/extensionUi'
import { THINKING_LEVELS, thinkingLevelLabel } from '@/utils/thinkingLevels'
import { cn } from '@/lib/utils'
import { focusRing, interactive } from '@/lib/ui'
import { clampCursor, moveCursor } from '@/lib/listCursor'
import { subscribeModelSelection } from '@/lib/modelSelection'
import {
  clearContextSnapshot,
  contextItemsToRefs,
  loadContextSnapshot,
  mergeContextItems,
  removeContextItem,
  saveContextSnapshot,
  type ContextItem,
} from '@/context/contextItems'
import { subscribeContextItems } from '@/context/contextBus'
import { markContextAnnotationsSent } from '@/stores/annotations'
import { useFileJourney } from '@/stores/fileJourney'
import { FileJourneyActions } from '@/components/workbench/FileJourneyActions'
import { joinAbsolute } from '@/components/workbench/workspaceFiles'
import {
  AT_LIST_ID,
  SLASH_LIST_ID,
  AtMentionList,
  AttachMenu,
  LinkInputPopover,
  SlashCommandList,
  atOptionId,
  slashOptionId,
  type ToolMention,
} from './composerPickers'
import type { WorkspaceTreeEntry } from '@/types/workspace'
import { useComposerAttachments } from './useComposerAttachments'
import { useVoiceDictation } from './useVoiceDictation'
import { ComposerTags } from './ComposerTags'
import { ResumeHint } from './ResumeHint'
import { ComposerFooterBar } from './ComposerFooterBar'
import { SLASH_COMMANDS, STANDARD_THINKING_VALUES, type SlashCommandDef } from './slashCommandDefs'

export interface ChatInputProps extends Pick<CollaborationControlsProps, 'queued' | 'onClearQueue'> {
  /** 当前会话（权限模式切换需要它；未提供时不渲染权限选择器）。 */
  sessionId?: string
  isStreaming: boolean
  /** 用户 shell 命令执行中：停止按钮走 abortShell，不是 cancel。 */
  shellRunning?: boolean
  connected: boolean
  canSend: boolean
  models: ModelInfo[]
  initialProviderId?: string
  initialModelName?: string
  onSend: (text: string, refs: ParsedRef[], providerId?: string, modelName?: string, clientMsgId?: string) => boolean
  onCollaboration: (mode: 'steer' | 'follow_up', message: string) => boolean
  onStop: () => void
  onModelChange?: (providerId: string, modelName: string) => void
  onSlashCommand?: (name: string, args: string) => Promise<string | void>
  /**
   * 用户 shell 模式（pi `!` / `!!`）：直接执行命令，不经过模型。
   * 返回错误文案；undefined 表示已接受并已渲染结果。
   */
  onShellCommand?: (command: string, excludeFromContext: boolean) => Promise<string | void>
  /** 私密会话不落草稿（localStorage 里不该留私密对话的内容）。 */
  draftEnabled?: boolean
  /** 新对话封面的简短输入提示。 */
  landing?: boolean
  /**
   * 小窗紧凑态（420×680）：只保留附件、语音、输入、发送与模型下拉，
   * 收起工作区选择、模型循环、自动路由提示与权限选择器。
   * 理由：这四项在半屏宽里既挤又低频，展开全屏后随时可用——渐进式披露，不是砍功能。
   */
  compact?: boolean
}

export const ChatInput = memo(function ChatInput(props: ChatInputProps) {
  const { sessionId, isStreaming, shellRunning = false, connected, canSend, models, initialProviderId, initialModelName, onSend, onStop, onModelChange, onSlashCommand, onShellCommand, draftEnabled = true, compact = false } = props
  const busy = isStreaming || shellRunning
  // R5：当前会话的模型范围以设置页最新值为准；设置页保存后派发
  // maxma:setting-changed，useSetting 会跟着更新，下一次点“下一个模型”就生效，
  // 不必等新建会话。
  // undefined 表示设置还没读回来：此时让后端沿用会话创建时的范围，
  // 不要把“未加载”误当成“用户清空了范围”。
  const enabledModels = useSetting<string[] | undefined>('enabledModels', undefined)
  // 首次挂载就从该会话的草稿起手：ChatInput 通常在会话已就绪后才挂载，
  // 那时 sessionId 不会"变化"，只靠下面的切换 effect 会把刷新后的草稿读丢。
  const [text, setText] = useState(() => (draftEnabled ? readDraft(sessionId) : ''))
  const [restoredDraft, setRestoredDraft] = useState(() => /\S/.test(text) ? text : '')
  const [starterInsertion, setStarterInsertion] = useState<{ before: string; after: string } | null>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  const [notice, setNotice] = useState('')
  // EXT-UI-002：扩展 set_editor_text 预填输入框。输入框可能比事件晚挂载，
  // 所以文本先存 store，挂载/切会话后在这里取走（取后清空，避免覆盖用户输入）。
  const pendingEditorText = useExtensionUiStore((s) =>
    sessionId ? s.uiBySession[sessionId]?.editorText ?? null : null,
  )
  const consumeEditorText = useExtensionUiStore((s) => s.consumeEditorText)
  useEffect(() => {
    if (!sessionId || pendingEditorText === null) return
    setRestoredDraft('')
    setText(pendingEditorText)
    consumeEditorText(sessionId)
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLTextAreaElement>('[data-slot="composer"] textarea')
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    })
  }, [consumeEditorText, pendingEditorText, sessionId])
  const [contextItems, setContextItems] = useState<ContextItem[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  // 草稿按会话隔离：切会话必须把半句留在原会话，不能带进另一个对话。
  const textRef = useRef('')
  textRef.current = text
  const draftSessionRef = useRef(sessionId)
  useLayoutEffect(() => {
    if (draftSessionRef.current === sessionId) {
      if (!draftEnabled) setRestoredDraft('')
      return
    }
    draftSessionRef.current = sessionId
    const draft = draftEnabled ? readDraft(sessionId) : ''
    setText(draft)
    setRestoredDraft(/\S/.test(draft) ? draft : '')
    setStarterInsertion(null)
    setNotice('')
  }, [draftEnabled, sessionId])
  useEffect(() => {
    if (!draftEnabled) return
    const timer = setTimeout(() => writeDraft(sessionId, text), 400)
    return () => clearTimeout(timer)
  }, [draftEnabled, sessionId, text])
  // 卸载/切会话时同步落盘：只清定时器会丢掉最后 400ms 内没触发的草稿。
  useLayoutEffect(() => {
    return () => {
      if (draftEnabled) writeDraft(sessionId, textRef.current)
    }
  }, [draftEnabled, sessionId])

  const focusDraftEnd = useCallback((expected: string) => {
    const editor = composerRef.current?.querySelector<HTMLTextAreaElement>('[data-slot="composer"] textarea')
    if (!editor) return
    editor.focus()
    requestAnimationFrame(() => {
      if (document.activeElement === editor && editor.value === expected) {
        editor.setSelectionRange(expected.length, expected.length)
      }
    })
  }, [])

  const insertStarter = useCallback((message: string) => {
    if (!props.landing || !message) return
    const before = textRef.current
    if (before === message || before.endsWith(`\n\n${message}`)) {
      focusDraftEnd(before)
      return
    }
    const separator = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
    const after = before + separator + message
    textRef.current = after
    setText(after)
    setRestoredDraft('')
    setStarterInsertion({ before, after })
    focusDraftEnd(after)
    void playInterfaceCue('starter')
  }, [focusDraftEnd, props.landing])
  const [attachMenu, setAttachMenu] = useState(false)
  const attachTrigger = useRef<HTMLButtonElement>(null)
  const [stickerOpen, setStickerOpen] = useState(false)
  const [stickerManagerOpen, setStickerManagerOpen] = useState(false)
  const restoreStickerFocus = useRef(false)
  const [linkMode, setLinkMode] = useState(false)
  const [linkValue, setLinkValue] = useState('')
  const [chosenProvider, setProviderId] = useState(initialProviderId)
  const [chosenModel, setModelName] = useState(initialModelName)
  const providerId = chosenProvider || models[0]?.provider || ''
  const modelName = chosenModel || models[0]?.name || ''
  // 降级卡可以把当前模型改到可用渠道：这里订阅同一个来源，pill 立刻跟着变，
  // 不用刷新页面，也不用把 setter 从 ChatView 一路传进来。
  useEffect(() => subscribeModelSelection((next) => {
    setProviderId(next.providerId)
    setModelName(next.modelName)
  }), [])
  const [atOpen, setAtOpen] = useState(false)
  const [atFilter, setAtFilter] = useState('')
  const [atActive, setAtActive] = useState(0)
  const [tools, setTools] = useState<ToolMention[]>([])
  const toolsRequested = useRef(false)
  const [atFiles, setAtFiles] = useState<WorkspaceTreeEntry[]>([])
  const [atRootId, setAtRootId] = useState('')
  const atRootsRequested = useRef(false)
  const [slashOpen, setSlashOpen] = useState(false)
  const [slashFilter, setSlashFilter] = useState('')
  const [slashActive, setSlashActive] = useState(0)
  const attachments = useComposerAttachments({ sessionId, setText, onNotice: setNotice, onStarter: insertStarter })
  /** hook 返回「需要提示给用户的话」，空串表示无事发生。 */
  const tip = async (pending: Promise<string> | string) => {
    const message = await pending
    if (message) setNotice(message)
  }
  const dictation = useVoiceDictation({ text, onTextChange: setText, onNotice: setNotice, sessionId })
  const { refs, setRefs, uploading } = attachments
  const hasText = /\S/.test(text)

  // C5：工作台上下文总线。面板只发 ContextItem，输入框按会话接收；
  // 快照存 localStorage（会话级 key），关掉工作台/刷新后引用还在。
  useEffect(() => {
    let storage: Storage | null = null
    try { storage = window.localStorage } catch { /* 隐私模式 */ }
    if (!sessionId) {
      setContextItems([])
      return
    }
    setContextItems(storage ? loadContextSnapshot(storage, sessionId) : [])
    const unsubscribe = subscribeContextItems(sessionId, (item) => {
      setContextItems((prev) => {
        const next = mergeContextItems(prev, item)
        if (storage) saveContextSnapshot(storage, sessionId, next)
        return next
      })
      const journey = useFileJourney.getState().journey
      const fileHandoff = journey?.destination === 'chat' && journey.sessionId === sessionId
        && item.kind === 'file' && item.path === joinAbsolute(journey.root.path, journey.file.path)
      setNotice(fileHandoff ? '' : `已引用：${item.label}`)
    })
    return unsubscribe
  }, [sessionId])

  const dropContextItem = useCallback((id: string) => {
    setContextItems((prev) => {
      const next = removeContextItem(prev, id)
      try {
        if (sessionId) saveContextSnapshot(window.localStorage, sessionId, next)
      } catch { /* 隐私模式 */ }
      return next
    })
  }, [sessionId])
  const removeRef = useCallback((item: ParsedRef) => {
    setRefs((prev) => prev.filter((ref) => ref !== item))
  }, [setRefs])

  const allRefs = useMemo(() => {
    const fromContext = contextItemsToRefs(contextItems)
    // 同一文件既被手动引用又被上下文引用时只留一条。
    const seen = new Set<string>()
    return [...refs, ...fromContext].filter((ref) => {
      const text = 'text' in ref ? (ref as { text?: string }).text ?? '' : ''
      const key = `${ref.type}|${'path' in ref ? ref.path : ''}|${'url' in ref ? ref.url : ''}|${text}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }, [refs, contextItems])

  const selectedModel = useMemo(
    () => models.find((model) => model.provider === providerId && model.name === modelName) ?? null,
    [models, modelName, providerId],
  )
  const hasImageRefs = allRefs.some((ref) => ref.type === 'image')

  const clearContext = () => {
    setContextItems([])
    try { if (sessionId) clearContextSnapshot(window.localStorage, sessionId) } catch { /* 隐私模式 */ }
  }

  useEffect(() => {
    const onSet = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail
      if (typeof detail === 'string') setText(detail)
    }
    window.addEventListener('maxma:set-composer', onSet)
    return () => { window.removeEventListener('maxma:set-composer', onSet) }
  }, [])

  // Composer 的内部 textarea 才是真实输入焦点；这里用事件桥接聚焦请求。
  useEffect(() => {
    const onFocus = () => {
      const el = document.querySelector<HTMLTextAreaElement>('[data-slot="composer"] textarea')
      el?.focus()
    }
    window.addEventListener('maxma:focus-composer', onFocus)
    return () => window.removeEventListener('maxma:focus-composer', onFocus)
  }, [])

  const openAtMenu = async (filter: string) => {
    setAtOpen(true)
    setAtActive(0)
    setAtFilter(filter)
    // 工具与工作区根各只请求一次：逐字输入 @xxx 时不再重复打 /tools。
    if (!toolsRequested.current) {
      toolsRequested.current = true
      try { setTools(((await api.listTools()) ?? []).map((t) => ({ ...t, kind: 'tool' as const }))) } catch { toolsRequested.current = false }
    }
    if (!atRootsRequested.current) {
      atRootsRequested.current = true
      try {
        const { roots } = await api.listWorkspaceRoots()
        const sorted = [...roots].sort((a, b) => Number(b.available !== false) - Number(a.available !== false) || b.last_used_at - a.last_used_at)
        setAtRootId(sorted[0]?.id ?? '')
      } catch { atRootsRequested.current = false }
    }
  }

  // 关闭菜单后允许下次重取工作区根：用户可能刚在文件面板里加了一个根，
  // 若把“已请求过”永久锁死，@ 文件搜索会一直到刷新页面才看见它。
  useEffect(() => {
    if (!atOpen) atRootsRequested.current = false
  }, [atOpen])

  // @ 的 pi 语义是“文件搜索”，Maxma 原来只搜工具。这里两者合并：
  // 文件项排前面（更像 pi），工具项保留，用户仍能 @tool。
  useEffect(() => {
    if (!atOpen || !atRootId) return
    let alive = true
    const timer = setTimeout(() => {
      void api.workspaceSearch(atRootId, atFilter)
        .then((result) => { if (alive) setAtFiles(result.entries.filter((e) => e.type === 'file' || e.type === 'dir').slice(0, 20)) })
        .catch(() => { if (alive) setAtFiles([]) })
    }, 120)
    return () => { alive = false; clearTimeout(timer) }
  }, [atOpen, atRootId, atFilter])

  const atMatches = useMemo<ToolMention[]>(() => {
    const q = atFilter.toLowerCase()
    const files: ToolMention[] = atFiles
      .filter((entry) => entry.path.toLowerCase().includes(q) || entry.name.toLowerCase().includes(q))
      .slice(0, 5)
      .map((entry) => ({
        name: entry.path,
        path: entry.path,
        label: entry.type === 'dir' ? `${entry.path}/` : entry.path,
        kind: 'file' as const,
      }))
    const toolItems: ToolMention[] = tools
      .filter((t) => t.name.toLowerCase().includes(q))
      .slice(0, 5)
    return [...files, ...toolItems]
  }, [tools, atFiles, atFilter])

  const insertAtMention = (mention: ToolMention) => {
    const fileToken = mention.kind === 'file' && mention.path
      ? (/\s/.test(mention.path) ? `@"${mention.path}"` : `@${mention.path}`) + (mention.path.endsWith('/') ? '' : ' ')
      : `@${mention.name} `
    setText((prev) => {
      const lineStart = prev.lastIndexOf('\n') + 1
      return prev.slice(0, lineStart) + prev.slice(lineStart).replace(/@(?:"[^"]*"?|\S*)$/, fileToken)
    })
    setAtOpen(false)
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-slot="composer"] textarea')?.focus())
  }

  // PROMPT-TPL-001：pi 发现的提示词模板也进补全列表。
  // 本地 10 条是 Maxma 自己的命令；模板来自 `~/.pi/agent/prompts/*.md`，
  // 由引擎分发（见 slashCommands.ts 的 default 分支）。此前用户放了模板也看不见。
  // THINK-PICK-001：思考档位直接放在输入框底部——此前只有「设置 → 推理预算」
  // 能改，聊天时想调要跳两层菜单。
  const thinkingLevel = useChatStore((s) => s.thinkingLevel)
  const setThinkingLevel = useChatStore((s) => s.setThinkingLevel)
  const [thinkingOptions, setThinkingOptions] = useState<string[] | null>(null)

  const [templates, setTemplates] = useState<SlashCommandDef[]>([])
  useEffect(() => {
    if (!sessionId) return
    let alive = true
    // 模板与扩展命令一起取：两者都进斜杠菜单，但模板会被引擎展开成提示词，
    // 命令由扩展 handler 执行；缺任何一类，用户都只能盲打。
    void Promise.all([
      api.getPromptTemplates(sessionId),
      api.getCommands(sessionId).catch(() => ({ commands: [] })),
    ])
      .then(([tpl, cmd]) => {
        if (!alive) return
        const templateItems: SlashCommandDef[] = (tpl.templates ?? []).map((t) => ({
          name: t.name,
          description: t.description || '提示词模板',
          usage: t.argument_hint ? `/${t.name} ${t.argument_hint}` : `/${t.name}`,
          source: 'template' as const,
        }))
        const commandItems: SlashCommandDef[] = (cmd.commands ?? []).map((command) => ({
          name: command.name,
          description: command.description || (command.source === 'skill' ? '技能命令' : '扩展命令'),
          usage: command.source === 'skill' ? `/${command.name} ` : `/${command.name}`,
          source: command.source === 'skill' ? 'skill' as const : 'extension' as const,
        }))
        setTemplates([...templateItems, ...commandItems])
      })
      .catch(() => { /* 会话未就绪时静默：模板是增强项，不该阻断输入 */ })
    return () => { alive = false }
  }, [sessionId])

  // STATE-001：pi 的会话状态。`routed_model` 只在虚拟模型被选中且已有成功应答时非空。
  // 每轮结束后刷新一次——路由结果是"最近一次成功应答"的物理模型，跑完才准。
  const [routedModel, setRoutedModel] = useState<{ provider: string; id: string; name: string } | null>(null)
  const [liveModel, setLiveModel] = useState<{ provider: string; id: string } | null>(null)
  useEffect(() => {
    if (!sessionId || isStreaming) return
    let alive = true
    void api.getSessionState(sessionId)
      .then((st) => {
        if (!alive) return
        setRoutedModel(st.routed_model ?? null)
        setLiveModel(st.model ? { provider: st.model.provider, id: st.model.id } : null)
      })
      .catch(() => { /* 会话未就绪时静默：这是展示增强，不该阻断输入 */ })
    return () => { alive = false }
  }, [sessionId, isStreaming])

  // 当前模型**实际支持**的档位（pi 按模型裁剪）。拿不到时不限制——宁可不限，
  // 也不要凭空隐藏用户能用的档位。
  //
  // ⚠️ 依赖里必须有 isStreaming：会话的模型是 chat-ws 按**每条消息的**
  // provider/model 现切的（`record.session.setModel`），首屏挂载时后端还用着
  // 建会话时的默认模型。只在 sessionId 变化时取，会拿到"上一个模型"的档位表
  // （实测：默认会话是 gpt-4o，只有 off；换成免费推理模型后仍显示 off）。
  // 每轮结束后重取一次即可对齐。
  useEffect(() => {
    if (!sessionId || isStreaming) return
    let alive = true
    void api.getThinkingLevels(sessionId)
      .then((r) => { if (alive) setThinkingOptions(r.available) })
      .catch(() => { /* 静默：这是增强项 */ })
    return () => { alive = false }
  }, [sessionId, isStreaming])

  // 标准五档始终可选；xhigh / max 只在当前选中模型确实是后端最近一次会话模型且
  // 引擎声明支持时露出，避免切换模型后沿用上一个模型的扩展档位。
  const thinkingMenuOptions = useMemo(() => {
    const extended = liveModel?.provider === providerId && liveModel.id === modelName
      ? thinkingOptions ?? []
      : []
    const options: { value: string; label: string }[] = THINKING_LEVELS
      .filter((level) => STANDARD_THINKING_VALUES.has(level.value) || extended.includes(level.value))
      .map((level) => ({ value: level.value as string, label: level.label as string }))
    if (!options.some((option) => option.value === thinkingLevel)) {
      options.push({ value: thinkingLevel, label: `${thinkingLevelLabel(thinkingLevel)}（当前模型不支持）` })
    }
    return options
  }, [liveModel, modelName, providerId, thinkingLevel, thinkingOptions])

  const slashMatches = useMemo(() => {
    const q = slashFilter.toLowerCase()
    const localNames = new Set(SLASH_COMMANDS.map((c) => c.name))
    // 本地命令优先，模板里同名的跳过（避免一条命令出现两次）。
    const extra = templates.filter((t) => !localNames.has(t.name))
    return [...SLASH_COMMANDS, ...extra].filter((c) => c.name.startsWith(q))
  }, [slashFilter, templates])

  const runSlash = async (name: string, args: string) => {
    setSlashOpen(false)
    setSlashFilter('')
    setText('')
    if (!onSlashCommand) return
    const feedback = await onSlashCommand(name, args)
    if (typeof feedback === 'string' && feedback) setNotice(feedback)
  }

  // 补全菜单里也可能有候选被过滤掉：行数变少时把游标夹回合法行，别停在不存在的那条上。
  useEffect(() => { setAtActive((current) => clampCursor(current, atMatches.length)) }, [atMatches.length])
  useEffect(() => { setSlashActive((current) => clampCursor(current, slashMatches.length)) }, [slashMatches.length])

  /**
   * `/` 与 `@` 两个菜单的键盘路径（以前只有鼠标：候选在高亮，方向键却什么都不做）。
   * 返回 true 表示这个键已经被菜单用掉，不再落到「Enter 发送」上。
   */
  const handleComposerKey = (event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const atMenu = atOpen && atMatches.length > 0
    const slashMenu = !atMenu && slashOpen && slashMatches.length > 0
    if (!atMenu && !slashMenu) return false

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const delta = event.key === 'ArrowDown' ? 1 : -1
      if (atMenu) setAtActive((current) => moveCursor(current, delta, atMatches.length))
      else setSlashActive((current) => moveCursor(current, delta, slashMatches.length))
      return true
    }
    if (event.key === 'Escape') {
      if (atMenu) setAtOpen(false)
      else setSlashOpen(false)
      return true
    }
    if (event.key === 'Tab') {
      // 菜单开着时 Tab 的默认行为是把焦点挪走，等于把没写完的那半句丢掉；
      // 这里让它等同于「采用当前候选」。
      if (atMenu) {
        const pick = atMatches[atActive]
        if (pick) insertAtMention(pick)
      } else {
        const pick = slashMatches[slashActive]
        if (pick) void runSlash(pick.name, '')
      }
      return true
    }
    if (event.key === 'Enter' && atMenu) {
      const pick = atMatches[atActive]
      if (pick) insertAtMention(pick)
      return true
    }
    return false
  }

  const insertSticker = (sticker: StickerItem) => {
    const marker = sticker.marker ?? `<sticker:${sticker.path}>`
    setText((prev) => (prev ? `${prev} ${marker}` : marker))
    closeStickerPicker()
  }

  const closeStickerPicker = () => {
    restoreStickerFocus.current = true
    setStickerOpen(false)
  }

  // 等 React 真正卸载浮层后再聚焦，避免 requestAnimationFrame 抢在提交前。
  useEffect(() => {
    if (stickerOpen || !restoreStickerFocus.current) return
    restoreStickerFocus.current = false
    document.querySelector<HTMLTextAreaElement>('[data-slot="composer"] textarea')?.focus()
  }, [stickerOpen])

  /** 点击即发送：把当前输入和表情标记一起发出，成功才清空。 */
  const sendStickerNow = (sticker: StickerItem) => {
    if (uploading) return
    if (!connected || !canSend) {
      setNotice('连接尚未就绪，表情没有发出')
      return
    }
    if (!providerId || !modelName) {
      setNotice('没有可用的模型，表情没有发出')
      return
    }
    const marker = sticker.marker ?? `<sticker:${sticker.path}>`
    const value = text.trim() ? `${text.trim()}\n${marker}` : marker
    const sent = onSend(value, allRefs, providerId || undefined, modelName || undefined)
    if (sent) {
      markContextAnnotationsSent(sessionId, contextItems)
      setText(''); setRefs([]); clearContext(); setNotice(''); closeStickerPicker()
    } else {
      setNotice('表情发送失败，请检查连接后重试')
    }
  }

  const adjust = (mode: 'steer' | 'follow_up') => {
    if (uploading || !hasText || !connected || !isStreaming) return
    if (allRefs.length) return setNotice('调整仅支持文字，请先移除附件和引用')
    if (text.trim().length > 4000) return setNotice('调整内容限 4000 字')
    if (!props.onCollaboration(mode, text.trim())) return setNotice('调整未送达，请重试')
    setText('')
    setNotice('')
  }

  const submit = () => {
    const value = text.trim()
    // 只贴图/只挂文件也是有效消息：正文可以为空，但 refs 必须至少有一条。
    if (!value && allRefs.length === 0) return
    // `/name args`：命中已知命令就带参数执行；未命中的 `/xxx` 才作为普通消息发出。
    const cmdMatch = value.match(/^\/([A-Za-z_-]+)(?:\s+([\s\S]*))?$/)
    if (cmdMatch && SLASH_COMMANDS.some((c) => c.name === cmdMatch[1])) {
      void runSlash(cmdMatch[1], cmdMatch[2] ?? '')
      return
    }
    if (slashOpen && slashMatches[slashActive]) {
      void runSlash(slashMatches[slashActive].name, '')
      return
    }
    if (!connected) {
      setNotice('连接尚未就绪，消息没有发出——请稍候或点「重连」')
      return
    }
    // pi CLI 的 `!` / `!!`：直接跑 shell，不经过模型。`!!` 只留在会话历史，
    // 不进入下一轮模型上下文。shell 不需要选模型，所以放在 canSend 检查前。
    if (value.startsWith('!') && !value.startsWith('!=')) {
      if (!onShellCommand) {
        setNotice('当前界面未接通 shell 模式')
        return
      }
      const exclude = value.startsWith('!!')
      const command = value.slice(exclude ? 2 : 1).trim()
      if (!command) {
        setNotice('用法：! <命令>（!! 不进入模型上下文）')
        return
      }
      void (async () => {
        const feedback = await onShellCommand(command, exclude)
        if (feedback) {
          setNotice(feedback)
          return
        }
        setText(''); setNotice(''); setRefs([]); clearContext(); setAtOpen(false)
      })()
      return
    }
    if (!canSend) {
      setNotice('尚未选择模型，消息没有发出')
      return
    }
    if (isStreaming) return adjust('steer')
    if (!providerId || !modelName) {
      // 列表暂时为空时仍允许用上次选中的模型发送；两者都缺失才提示
      setNotice('没有可用的模型，消息没有发出——请先在「模型」里添加渠道')
      return
    }
    if (hasImageRefs && selectedModel?.supportsVision !== true) {
      setNotice('当前模型未声明支持图片输入，图片没有发出。请移除图片，或切换到支持视觉的模型。')
      return
    }
    const sent = onSend(value, allRefs, providerId || undefined, modelName || undefined)
    if (sent) {
      markContextAnnotationsSent(sessionId, contextItems)
      setText(''); setNotice(''); setRefs([]); clearContext(); setAtOpen(false)
    } else setNotice('消息发送失败，请检查连接后重试')
  }

  const [cyclingModel, setCyclingModel] = useState(false)
  const cycleModel = useCallback(async () => {
    if (!sessionId || cyclingModel) return
    setCyclingModel(true)
    try {
      const result = await api.cycleSessionModel(sessionId, 'forward', enabledModels)
      if (!result.model) {
        setNotice('当前范围内只有一个可用模型，无法继续切换')
        return
      }
      setProviderId(result.model.provider)
      setModelName(result.model.id)
      onModelChange?.(result.model.provider, result.model.id)
      setNotice(`已切换到 ${result.model.name || result.model.id}`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setCyclingModel(false)
    }
  }, [cyclingModel, enabledModels, onModelChange, sessionId])
  const pickModel = useCallback((provider: string, name: string) => {
    setProviderId(provider)
    setModelName(name)
    onModelChange?.(provider, name)
  }, [onModelChange])

  // 同一时刻只认一个补全菜单：`/goal @xxx` 这种输入里两个都想开，
  // 叠在一起会挡住候选，谁也说不出 Tab 会选哪个。`@` 更具体，优先它。
  const atMenuOpen = atOpen && atMatches.length > 0
  const slashMenuOpen = !atMenuOpen && slashOpen && slashMatches.length > 0
  const activeMenuId = atMenuOpen ? AT_LIST_ID : slashMenuOpen ? SLASH_LIST_ID : undefined
  const activeOptionId = atMenuOpen ? atOptionId(atActive) : slashMenuOpen ? slashOptionId(slashActive) : undefined

  return (
    <div className="chat-input shrink-0 px-3 pb-3 sm:px-4">
      {notice && (
        <div role="status" data-testid="chat-input-notice" className="chat-input-notice mx-auto mb-2.5 flex max-w-3xl items-center justify-between gap-3 rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper)] px-3.5 py-2.5 font-mono text-micro text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">{notice}</span>
          <div className="flex items-center gap-2">
            <button type="button" className="text-foreground hover:underline" onClick={() => { void safeCopyText(notice) }}>复制</button>
            <button type="button" className={cn('px-1', interactive, focusRing, 'hover:text-foreground')} onClick={() => setNotice('')} aria-label="关闭提示">✕</button>
          </div>
        </div>
      )}
      <div ref={composerRef} className="chat-input-inner relative mx-auto w-full">
        {draftEnabled && restoredDraft && text === restoredDraft && pendingEditorText === null && (
          <ResumeHint key={sessionId} kind="draft" className="mb-1.5" />
        )}
        <FileJourneyActions sessionId={sessionId} />
        {props.landing && starterInsertion && text === starterInsertion.after && (
          <div className="mb-1.5 flex items-center justify-between gap-2 px-1 text-caption text-muted-foreground">
            <span role="status">已经放进草稿了</span>
            <button
              type="button"
              className="rounded-sm px-1.5 py-1 text-foreground underline decoration-[var(--nd-rule-strong)] underline-offset-2"
              onClick={() => {
                textRef.current = starterInsertion.before
                setText(starterInsertion.before)
                setStarterInsertion(null)
                focusDraftEnd(starterInsertion.before)
              }}
            >
              撤销添加
            </button>
          </div>
        )}
        <Presence open={attachMenu} duration={160} className="composer-popover-presence">
          <AttachMenu
            canReferenceLocal={Boolean(window.maxmaDesktop?.pickPath)}
            onDismiss={() => { setAttachMenu(false); attachTrigger.current?.focus() }}
            onPickImage={() => { setAttachMenu(false); fileRef.current?.click() }}
            onPickFile={() => { setAttachMenu(false); void tip(attachments.addPathRefs('file')) }}
            onPickFolder={() => { setAttachMenu(false); void tip(attachments.addPathRefs('folder')) }}
            onAddLink={() => { setAttachMenu(false); setLinkMode(true) }}
            onPickSticker={() => { setAttachMenu(false); setStickerOpen(true) }}
          />
        </Presence>
        <Presence open={stickerOpen} duration={170} className="composer-popover-presence">
          <StickerPicker
            onSelect={insertSticker}
            onSendNow={sendStickerNow}
            onManage={() => { setStickerOpen(false); setStickerManagerOpen(true) }}
            onClose={closeStickerPicker}
          />
        </Presence>
        <StickerManagerDialog open={stickerManagerOpen} onOpenChange={setStickerManagerOpen} />
        {linkMode && (
          <LinkInputPopover
            value={linkValue}
            onChange={setLinkValue}
            onAdd={() => {
              const message = attachments.addLinkRef(linkValue)
              if (message) setNotice(message)
              else { setLinkValue(''); setLinkMode(false) }
            }}
            onCancel={() => setLinkMode(false)}
          />
        )}
        {atMenuOpen && (
          <AtMentionList
            matches={atMatches}
            active={atActive}
            onHover={setAtActive}
            onPick={insertAtMention}
          />
        )}
        {slashMenuOpen && (
          <SlashCommandList
            matches={slashMatches}
            active={slashActive}
            onHover={setSlashActive}
            onPick={(name) => void runSlash(name, '')}
          />
        )}
        <Composer
          value={text}
          onValueChange={(next) => {
            if (restoredDraft) setRestoredDraft('')
            if (starterInsertion) setStarterInsertion(null)
            setText(next)
            if (next.startsWith('/')) {
              setSlashOpen(true)
              setSlashFilter(next.match(/^\/\s*(\S*)/)?.[1] ?? '')
              setSlashActive(0)
            } else if (slashOpen) {
              setSlashOpen(false)
            }
            // @ 工具提及：光标前是 @ 开头的片段时打开补全。
            // R11-8：同时识别 `@"path with spaces"`，否则手动输入带引号路径
            // 时补全框永远不弹（insertAtMention 生成的就是这种形式）。
            const lastLine = next.slice(next.lastIndexOf('\n') + 1)
            const at = lastLine.match(/@(?:"([^"]*)"?|(\S*))$/)
            if (at) void openAtMenu(at[1] ?? at[2] ?? '')
            else if (atOpen) setAtOpen(false)
          }}
          onSubmit={submit}
          onStop={onStop}
          onKeyDownBeforeSend={handleComposerKey}
          onPasteFiles={(files) => void tip(attachments.pickFiles(files))}
          onDropFiles={(files) => void tip(attachments.pickFiles(files))}
          running={busy}
          sendLabel="发送消息"
          stopLabel={shellRunning ? '停止命令' : '停止生成'}
          canSubmit={canSend && connected && !shellRunning && !uploading && (hasText || allRefs.length > 0)}
          placeholder={!connected ? '连接已断开…' : isStreaming ? '补充要求，Enter 立即调整' : props.landing ? '想说什么，先写一句…' : '接着说…（Enter 发送，Shift+Enter 换行）'}
          className="bg-card"
          textareaProps={{
            'aria-label': '消息输入框',
            id: 'composer-textarea',
            role: 'combobox',
            'aria-expanded': Boolean(activeMenuId),
            'aria-controls': activeMenuId,
            'aria-activedescendant': activeOptionId,
          }}
          leading={
            <>
              {/* 不再只收图片：后端 /api/upload 的白名单覆盖文本/代码/PDF/Office/图片，
                  在 accept 上重复一份等于两处维护（而且很容易只改一边）。 */}
              <input
                ref={fileRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  void tip(attachments.pickFiles(e.currentTarget.files))
                  e.currentTarget.value = ''
                }}
                aria-label="添加附件"
              />
              <button
                ref={attachTrigger}
                type="button"
                className={cn('press-scale flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground', interactive, focusRing, 'hover:bg-accent hover:text-foreground disabled:opacity-50')}
                onClick={() => setAttachMenu((v) => !v)}
                disabled={busy}
                aria-label="添加附件：文件、文件夹、链接或表情"
                aria-haspopup="menu"
                aria-expanded={attachMenu}
                title="添加附件（也可直接拖入或粘贴文件）"
              >
                <Paperclip className="size-4" />
              </button>
              <button
                type="button"
                data-voice-state={dictation.listening ? (dictation.transcribing ? 'transcribing' : 'listening') : 'idle'}
                className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', interactive, focusRing,
                  dictation.listening ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}
                onClick={dictation.toggle}
                disabled={busy && !dictation.listening}
                aria-pressed={dictation.listening}
                aria-label={dictation.listening ? '停止语音输入' : '语音输入'}
                title="语音输入（本地离线识别）"
              >
                <Mic className={cn('size-4', dictation.listening && 'animate-pulse')} />
              </button>
            </>
          }
          tags={allRefs.length > 0 || contextItems.length > 0 || attachments.pending.length > 0
            ? (
                <ComposerTags
                  refs={refs}
                  contextItems={contextItems}
                  pending={attachments.pending}
                  refMeta={attachments.refMeta}
                  onRemoveRef={removeRef}
                  onRemovePending={attachments.removePending}
                  onRemoveContext={dropContextItem}
                />
              )
            : undefined}
        />
        {isStreaming && (
          <CollaborationControls
            queued={props.queued}
            onClearQueue={props.onClearQueue}
            disabled={!connected || uploading || !hasText}
            onAdjust={adjust}
          />
        )}
        <ComposerFooterBar
          compact={compact}
          sessionId={sessionId}
          providerId={providerId}
          modelName={modelName}
          models={models}
          thinkingLevel={thinkingLevel}
          thinkingOptions={thinkingMenuOptions}
          onThinkingChange={setThinkingLevel}
          onPick={pickModel}
          cyclingModel={cyclingModel}
          onCycleModel={cycleModel}
          routedModel={routedModel}
        />
      </div>
    </div>
  )
})
