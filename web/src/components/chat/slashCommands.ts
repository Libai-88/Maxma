/** 斜杠命令执行器（React 版）：把 /命令 分发给既有操作。
 *
 * 返回值是给用户的
 * 可见反馈（成功/失败原因），由 `ChatInput` 的提示条展示。 */
import { api } from '@/api'
import { useChatStore } from '@/stores/chat'
import { invalidateTurnsCache } from '@/hooks/useChat'
import { safeCopyText } from '@/lib/clipboard'
import { SLASH_COMMANDS } from '@/components/chat/slashCommandDefs'

export interface SlashContext {
  sessionId: string
  isStreaming: boolean
  privateMode: boolean
  autoApprove: boolean
  planMode: boolean
  setPrivateMode: (v: boolean) => void
  setAutoApprove: (v: boolean) => void
  setPlanMode: (v: boolean) => void
  sendPlanMode: (enabled: boolean) => boolean
  sendGoalAction: (action: 'set' | 'replace' | 'pause' | 'resume' | 'drop', objective?: string, tokenBudget?: number) => boolean
  sendCheckpointAction: (action: 'save' | 'restore', goal?: string) => boolean
  removeTurns: (n: number) => void
  retryLast: () => void
  /**
   * EXT-UI-001 / PROMPT-TPL-001：把未登记的命令原样发给引擎。
   *
   * 存在的理由：pi 的扩展命令与 prompt templates 由引擎分发，前端无法穷举。
   * 不提供时回落到「未知命令」——那是**降级**，不是等价行为。
   */
  sendRaw?: (text: string) => boolean
}

/**
 * 用户 shell 模式（pi `!` / `!!`）：命令不经过模型，输出以系统事件落到当前
 * 会话；`excludeFromContext` 为 true 时 pi 只记历史、不送下一轮上下文。
 *
 * 返回错误文案；undefined 表示已执行并已渲染结果。
 */
export async function runShellCommand(
  command: string,
  excludeFromContext: boolean,
  sessionId: string,
): Promise<string | void> {
  const cmd = command.trim()
  if (!cmd) return '用法：/shell [--no-context] <命令>（或 !命令 / !!命令）'
  if (!sessionId) return 'shell 执行失败：没有活动会话'
  const channel = useChatStore.getState().getChannel(sessionId)
  if (!channel) return 'shell 执行失败：会话通道未建立'
  if (channel.isStreaming || channel.currentTurn) {
    return '正在生成回复，等本轮结束后再执行 shell 命令'
  }
  // T1：先落一个“运行中”的占位轮次，再发请求。sidecar 的
  // bash_execution_update 会按 detail=shell_running 找到它并逐块追加；
  // 若等 HTTP 返回后再 push，长命令执行期间界面看起来像卡死。
  const turnId = `shell-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const startedAt = Date.now()
  channel.shellRunning = { command: cmd, turnId }
  channel.turns.push({
    id: turnId,
    userMessage: `${excludeFromContext ? '!!' : '!'} ${cmd}`,
    refs: [],
    events: [{
      kind: 'system',
      detail: 'shell_running',
      content: `$ ${cmd}\n`,
      timestamp: startedAt,
    }],
    memoryEvents: [],
    finalAnswer: null,
  })
  useChatStore.getState().bump()
  try {
    const result = await api.runShell(sessionId, cmd, excludeFromContext)
    const status: string[] = [
      `退出码：${result.exit_code ?? '—'}${result.cancelled ? '（已取消）' : ''}`,
    ]
    if (result.truncated) {
      status.push(result.full_output_path
        ? `输出已截断，完整输出：${result.full_output_path}`
        : `输出已截断${result.full_output_error ? `：${result.full_output_error}` : ''}`)
    }
    if (excludeFromContext) status.push('本次输出不进入下一轮模型上下文（!!）')
    const target = channel.turns.find((t) => t.id === turnId)
    const content = [`$ ${cmd}`, ...status, '', result.output || '(无输出)'].join('\n')
    if (target) {
      target.events = [{ kind: 'system', detail: 'shell', content, timestamp: Date.now() }]
    } else {
      channel.turns.push({
        id: turnId,
        userMessage: `${excludeFromContext ? '!!' : '!'} ${cmd}`,
        refs: [],
        events: [{ kind: 'system', detail: 'shell', content, timestamp: Date.now() }],
        memoryEvents: [],
        finalAnswer: null,
      })
    }
    useChatStore.getState().bump()
    return
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    const target = channel.turns.find((t) => t.id === turnId)
    if (target) {
      target.events = [{
        kind: 'system',
        detail: 'shell',
        content: `$ ${cmd}\n\n错误：${message}`,
        timestamp: Date.now(),
      }]
      useChatStore.getState().bump()
    }
    return 'shell 执行失败：' + message
  } finally {
    if (channel.shellRunning?.turnId === turnId) channel.shellRunning = null
    useChatStore.getState().bump()
  }
}

export async function runSlashCommand(name: string, args: string, ctx: SlashContext): Promise<string | void> {
  const sid = ctx.sessionId
  switch (name) {
    case 'shell': {
      // `/shell` 与 `!` 共用执行器；`--no-context` 等价 pi 的 `!!`。
      const noContext = /^--(?:no-context|silent)\s+/i.test(args)
      const command = noContext ? args.replace(/^--(?:no-context|silent)\s+/i, '') : args
      return runShellCommand(command, noContext, sid)
    }
    case 'help': {
      const lines = ['可用斜杠命令：', ...SLASH_COMMANDS.map((c) => `· ${c.usage ?? '/' + c.name} — ${c.description}`)]
      const ch = useChatStore.getState().getChannel(sid)
      ch.turns.push({
        id: `slash-help-${Date.now()}`,
        userMessage: '',
        refs: [],
        events: [{ kind: 'system', detail: 'slash_help', content: lines.join('\n'), timestamp: Date.now() }],
        memoryEvents: [],
        finalAnswer: null,
      })
      useChatStore.getState().bump()
      return
    }
    case 'copy': {
      const ch = useChatStore.getState().getChannel(sid)
      let text = ''
      try {
        text = (await api.getLastAssistantText(sid)).text
      } catch {
        // 后端不可用时回退到前端已渲染的最后一轮回答
      }
      if (!text.trim()) {
        text = ch.currentTurn?.finalAnswer
          ?? [...ch.turns].reverse().find((t) => t.finalAnswer?.trim())?.finalAnswer
          ?? ''
      }
      if (!text.trim()) return '没有可复制的回答'
      const ok = await safeCopyText(text)
      return ok ? `已复制最后一条回答（${text.length} 字）` : '复制失败：剪贴板不可用'
    }
    case 'plan': {
      const next = !ctx.planMode
      if (!ctx.sendPlanMode(next)) return '计划模式切换失败：连接未就绪'
      ctx.setPlanMode(next)
      return next ? '已开启计划模式：Agent 将先规划后执行' : '已关闭计划模式'
    }
    case 'goal': {
      const sub = args.split(/\s+/)[0]?.toLowerCase()
      if (sub === 'pause' || sub === 'resume' || sub === 'drop') {
        if (!ctx.sendGoalAction(sub)) return '目标操作失败：连接未就绪'
        return sub === 'pause' ? '目标已暂停' : sub === 'resume' ? '目标已恢复' : '目标已放弃'
      }
      if (!args.trim()) return '用法：/goal <目标>（或 /goal pause|resume|drop）'
      if (!ctx.sendGoalAction('set', args.trim())) return '目标设置失败：连接未就绪'
      return '目标已设定，Agent 将朝目标推进'
    }
    case 'checkpoint': {
      const action = args.trim().toLowerCase() === 'restore' ? 'restore' : 'save'
      if (!ctx.sendCheckpointAction(action)) return '请求失败：连接未就绪'
      return action === 'save' ? '已请求创建检查点，将在下一轮执行' : '已请求回到最近检查点，将在下一轮执行'
    }
    case 'undo': {
      if (ctx.isStreaming) return '正在生成回复，请等待完成后撤回'
      try {
        const result = await api.undoMessages(sid, 1)
        if ((result.deleted_count ?? 0) > 0) { ctx.removeTurns(1); return '已撤回上一轮' }
        return '没有可撤回的对话'
      } catch (e) { return '撤回失败：' + (e instanceof Error ? e.message : String(e)) }
    }
    case 'abort-compact': {
      try {
        const r = await api.abortCompaction(sid)
        return r.compacting ? '已请求取消，压缩仍在收尾' : '已取消压缩'
      } catch (e) { return '取消失败：' + (e instanceof Error ? e.message : String(e)) }
    }
    case 'retry': { ctx.retryLast(); return }
    case 'compact': {
      try {
        // pi 官方语义：`/compact [instructions]`，参数用于聚焦摘要重点。
        const instructions = args.trim()
        const result = await api.compactSession(sid, 20, instructions || undefined)
        if (result.compressed === false) return '上下文无需压缩'
        if (typeof result.tokens_before === 'number') {
          const after = typeof result.tokens_after === 'number' ? `约 ${result.tokens_after}` : '约 ?'
          return `上下文已压缩：${result.tokens_before} → ${after} tokens`
        }
        return result.detail || '上下文已压缩'
      } catch (e) { return '压缩失败：' + (e instanceof Error ? e.message : String(e)) }
    }
    case 'clear': {
      try { await api.clearSessionMessages(sid) } catch (e) { return '清空失败：' + (e instanceof Error ? e.message : String(e)) }
      const target = useChatStore.getState().getChannel(sid)
      target.turns.splice(0, target.turns.length)
      target.currentTurn = null
      target.error = null
      target.errorCategory = null
      target.errorTraceId = null
      target.errorDiagnostic = null
      useChatStore.getState().removeTurnsFromStorage(sid)
      invalidateTurnsCache(sid)
      useChatStore.getState().bump()
      return '会话已清空'
    }
    case 'private': {
      const next = !ctx.privateMode
      ctx.setPrivateMode(next)
      return next ? '已开启私密模式' : '已关闭私密模式'
    }
    case 'auto': {
      const next = !ctx.autoApprove
      ctx.setAutoApprove(next)
      return next ? '已开启自动执行' : '已切换为逐次确认'
    }
    default:
      // EXT-UI-001 / PROMPT-TPL-001：**未在本地登记的斜杠命令必须透传给引擎**。
      //
      // 此前这里一律回「未知命令」并中止，于是 pi 的两类真实能力全部不可达：
      //   1. 扩展用 `pi.registerCommand()` 注册的命令（如安全类扩展的确认命令）；
      //   2. `~/.pi/agent/prompts/*.md` 的 prompt templates（文件名即命令名）。
      // 两者都由 pi 在 `session.prompt()` 里分发（`expandPromptTemplates` 默认 true），
      // 前端不该替引擎决定"这个命令不存在"。
      //
      // 透传后由引擎裁决：真是未知命令时，模型会看到这段文本并如实回复。
      if (ctx.sendRaw) {
        const text = args ? `/${name} ${args}` : `/${name}`
        const ok = ctx.sendRaw(text)
        return ok ? undefined : '发送失败：连接未就绪'
      }
      return `未知命令：/${name}（输入 /help 查看全部命令）`
  }
}
