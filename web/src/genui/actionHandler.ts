/**
 * genui/actionHandler.ts — 生成式 UI 动作的宿主实现。
 *
 * ## 边界（这是安全关键）
 *
 * `onAction` 是「模型写的动作」与「应用真实能力」之间唯一的一道门。
 * 所以这里只做三件白名单内的事，绝不按事件参数去访问任意资源：
 *
 *   - `CopyText`   → 走 `safeCopyText`（兜住 WebView2 的权限拒绝）
 *   - `Notify`     → 走 `showToast`
 *   - `SendToChat` → 交给调用方决定怎么发（spike 里是回填输入框）
 *   - `RequestWrite` → **先过本地确认框，再把那句指令发给调用方**；写入本身
 *     仍由 agent 的审批门 / PathPolicy / 命令守卫 / 审计执行，本层不直接写
 *   - `continue_conversation`（`@ToAssistant` 的事件名）→ 同上
 *   - `open_url`（`@OpenUrl`）→ **不自动打开**，只提示。任意 URL 跳转由
 *     用户显式点链接，不由模型生成的内容触发。
 *
 * 其余事件类型一律只记日志，不执行。
 */
import { safeCopyText } from '@/lib/clipboard'
import { showError, showSuccess, showToast } from '@/lib/toast'
import { createLogger } from '@/utils/logger'

const log = createLogger('genui-action')

/** `Renderer` 的 onAction 事件形状（OpenUI 未导出统一类型时按需放宽）。 */
export interface GenUiActionEvent {
  type: string
  params?: Record<string, unknown>
  humanFriendlyMessage?: string
}

export interface GenUiActionDeps {
  /** 把文本作为用户消息送进对话。spike 里回填输入框，真实接入时发给会话。 */
  sendToChat: (message: string) => void
  /**
   * 写入动作的本地确认门。
   *
   * **缺省即拒绝**：没有传这个函数的宿主（spike 页、未来的其它渲染入口）
   * 一律不能执行写入，而不是跳过确认直接发。漏传的安全默认值必须是拒绝，
   * 否则新增一个宿主就悄悄开了一条无确认的写通道。
   */
  confirmWrite?: (options: { summary: string }) => Promise<boolean>
}

/** 只有参数名本身的值 —— 位置参数写错时收到的垃圾实参。 */
const PARAM_NAME_LIKE = /^(instruction|summary|message|text|danger|args?|params?)$/i

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

/** 处理一个动作事件。返回是否被白名单消费。 */
export async function handleGenUiAction(
  event: GenUiActionEvent,
  deps: GenUiActionDeps,
): Promise<boolean> {
  const params = event.params ?? {}

  switch (event.type) {
    case 'CopyText': {
      const text = str(params.text)
      if (!text) {
        showError('要复制的文本为空')
        return true
      }
      const ok = await safeCopyText(text)
      const label = str(params.label) || '已复制'
      if (ok) showSuccess(label)
      else showError('复制失败，请手动选择文本')
      return true
    }

    case 'Notify': {
      const message = str(params.message)
      if (!message) return true
      const tone = str(params.tone, 'info')
      if (tone === 'success') showSuccess(message)
      else if (tone === 'error') showError(message)
      else showToast(message, 'info')
      return true
    }

    case 'RequestWrite': {
      const instruction = str(params.instruction).trim()
      // 位置参数写错时（`@RequestWrite(instruction: "...")`），第一个实参收到
      // 的是参数字面量本身。这类值必须挡掉 —— 否则确认框里只剩一个词，
      // 用户只能盲点，确认门就退化成形式。
      if (instruction.length < 8 || PARAM_NAME_LIKE.test(instruction)) {
        showError('写入请求缺少具体说明，已拒绝执行')
        log.warn('[genui] RequestWrite 指令无效，拒绝:', instruction)
        return true
      }
      if (!deps.confirmWrite) {
        showError('当前界面不支持执行写入')
        log.warn('[genui] RequestWrite 被拒：宿主未提供 confirmWrite')
        return true
      }
      const ok = await deps.confirmWrite({ summary: instruction })
      if (!ok) {
        log.info('[genui] 用户取消写入:', instruction)
        return true
      }
      // 确认的那句话就是发出的那句话：不存在「确认 A、执行 B」。
      deps.sendToChat(instruction)
      return true
    }

    case 'SendToChat': {
      const message = str(params.message)
      if (!message) {
        showError('要发送的消息为空')
        return true
      }
      deps.sendToChat(message)
      return true
    }

    // `@ToAssistant(...)` 的运行时事件名。
    case 'continue_conversation': {
      const message = str(event.humanFriendlyMessage) || str(params.message)
      if (!message) return true
      deps.sendToChat(message)
      return true
    }

    // `@OpenUrl(...)`：不自动跳转。模型生成的内容不该直接导航浏览器。
    case 'open_url': {
      const url = str(params.url)
      log.warn('[genui] 拒绝自动打开外部链接:', url)
      showToast(`模型请求打开链接，已阻止：${url || '(空)'}`, 'warning')
      return true
    }

    default:
      log.info('[genui] 未处理的动作事件:', event.type, params)
      return false
  }
}
