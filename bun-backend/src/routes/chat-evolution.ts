/** 对话前的行为偏好上下文注入，从 chat-ws 拆出以控制路由文件体量。 */
import { getEvolutionContext, learnFromUserMessage } from "../evolution-ledger";
import {
  asksToRecall, conversationalText, declinesMemory, explicitlyRemembers,
  hasTemporaryScope, isSameAsBefore, isStickerFollowUp,
} from "../../../bun-shared/conversation-intent";

/** 行为偏好：只在已有请求路径上做确定性规则提炼与按需检索，不额外调用模型。 */
export function enrichWithEvolutionContext(message: string, sessionId: string, turnId: string): string {
  try {
    const text = conversationalText(message);
    if (!text || hasTemporaryScope(text) || declinesMemory(text) || explicitlyRemembers(text) ||
        isSameAsBefore(text) || isStickerFollowUp(text) || asksToRecall(text)) return message;
    // Ordinary tastes and one-off corrections stay in the conversation. An explicit
    // "remember" is handled by the memory tool, so a single request can't write twice.
    if (/^(?:从今往后|从今以后|以后|今后)[：:,，\s]*(?:都|也)?(?:请|麻烦你|你)?(?:尽量|一律|统一|不要|别再|每次|默认)?(?:叫我|称呼我|回答|回复|用|按|先|把|给我|发|做|写|读|整理|总结|翻译|搜索|检查|输出|保存|修改|运行|执行|打开)/.test(text)) {
      const rule = learnFromUserMessage(text, sessionId, turnId);
      if (rule) return message;
    }
    return `${message}${getEvolutionContext(text)}`;
  } catch (error) {
    console.warn(`[evolution] context unavailable: ${String(error)}`);
    return message;
  }
}
