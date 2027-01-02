import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { asksToRecall, declinesMemory, stickerMarkers, withoutEvolutionExcerpt } from "../../../bun-shared/conversation-intent";

function messageText(message: AgentMessage): string {
  if (message.role !== "user" && message.role !== "assistant" && message.role !== "toolResult") return "";
  if (typeof message.content === "string") return message.content;
  return message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n");
}

/** The active branch supplies the antecedent. An intervening user turn breaks the link. */
export function previousTurnHasSticker(messages: readonly AgentMessage[]): boolean {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === "assistant" && (message.stopReason === "stop" || message.stopReason === "length") &&
        stickerMarkers(messageText(message)).length > 0) return true;
    if (message.role === "user") return Boolean(stickerMarkers(messageText(message)).length &&
      !messageText(message).replace(/\[表情(?:包)?[:：][^\]\n]+\]|<sticker:[^<>\s]+>/g, "").trim());
  }
  return false;
}

const ASPECTS = /格式|风格|模板|习惯|要求|做法|约定|单位|设置|模型|方案|名字|名称|地址|日期|颜色|语言|\b(?:format|style|template|unit|setting|model|name|language)\b/gi;
const UNKNOWN = /不知道|不确定|不清楚|尚未确定|没(?:有)?(?:说过|提到|找到|确定)|你指的|\b(?:not sure|don't know|not found)\b/i;
const DECLARATION = /(?:用|采用|使用|按|选|设为|定为|叫|称呼|喜欢|偏好|包括|包含|分为|依次|先.{1,40}再|[:：=]|\b(?:use|uses|set to|is|are|prefer|choose)\b)/i;
const QUESTION_START = /^(?:请|麻烦你)?(?:你)?(?:还)?记得|^(?:你知道|是否|能否|可不可以|为什么|如何|怎么|什么|哪个|哪种|do you |what |which |how )/i;

function subjectWords(request: string): string[] {
  const subject = request.toLowerCase()
    .replace(/(?:长期记忆|上一次|那一次|上次|之前|以前|一贯|平时|原来|还记得|记不记得|记得|查(?:找|一下|查)?|检索|看看|保存|记住|用户|我(?:们)?|你(?:们)?|已经|原本|约好的|选定的|当时|定下的|说过的|用什么|用哪个|用哪种|是什么|是哪种|说的|哪个|哪种|什么|那个|那个来|一样|的|吗|呢|来做|来写|来吧|来$|^(?:按|沿用|照|采用|用)|\b(?:recall|please|remember|previous|usual|about|what|which|from|search|memory|still|use|that|the|our|you|your|did)\b)/gi, " ");
  return [...new Set((subject.replace(ASPECTS, " ").match(/[\p{Script=Han}]{2,}|[a-z0-9_-]{3,}/gu) ?? []))]
    .filter((word) => !/^(?:选择|采用|约定|还是|继续|回复|告诉|请问|帮忙|帮我|找找|一下|一下子|这次|一下看)$/.test(word));
}

/** Suppress recall only when a prior statement supplies evidence, not a passing mention or question. */
export function conversationAlreadyAnswers(request: string, history: readonly AgentMessage[]): boolean {
  if (/^(?:请)?(?:列出|查看|核对|检查|验证)\s*(?:我(?:的)?|已保存的|已存的|所有|全部)?\s*(?:长期)?记忆|\b(?:list|audit|verify) (?:my |stored )?memor/i.test(request)) return false;
  const canonical = request.replace(/(?:叫什么|怎么称呼|怎么叫)/g, "名字");
  const topics = subjectWords(canonical);
  const aspects = [...new Set((canonical.toLowerCase().match(ASPECTS) ?? []))];
  if (topics.length === 0 && aspects.length === 0) return false;
  function supports(statement: string, userAuthored: boolean) {
    const evidence = statement.split(/(?<=[。！？!?])|[，,；;\n]/u).filter((line) =>
      line.trim() && !/[?？]/.test(line) && !QUESTION_START.test(line.trim()) &&
      !asksToRecall(line.trim()) && !declinesMemory(line) && !UNKNOWN.test(line),
    ).join(" ").toLowerCase();
    if (!evidence || !topics.every((topic) => evidence.includes(topic))) return false;
    if (aspects.length > 0 && aspects.every((aspect) => evidence.includes(aspect))) return DECLARATION.test(evidence);
    if (userAuthored && aspects.length === 1 && /^(?:名字|名称|name)$/i.test(aspects[0]!) &&
        /(?:^|\s)(?:我叫|请叫我|叫我|我的名字是)|\b(?:call me|my name is)\b/i.test(evidence)) return true;
    if (aspects.length === 1 && /^(?:单位|unit)$/i.test(aspects[0]!) &&
        /公制|英制|米制|千克|公斤|摄氏|华氏|英里|metric|imperial/i.test(evidence)) return DECLARATION.test(evidence);
    // A format can be described in plain language without naming the word “格式”.
    return topics.length > 0 && aspects.every((aspect) => /格式|模板|方案|format|template/i.test(aspect)) &&
      /(?:先.{1,40}再|分(?:成|为)|标题|小节|markdown|表格|template|format)/i.test(evidence);
  }
  if (supports(request, true)) return true;
  return history.some((message) => {
    if (message.role === "toolResult" && message.toolName !== "search_memories") return false;
    if (message.role === "assistant" && message.stopReason !== "stop" && message.stopReason !== "length") return false;
    const text = withoutEvolutionExcerpt(messageText(message)).replace(/<file(?:\s[^>]*)?>[\s\S]*?<\/file>/gi, "");
    return supports(text, message.role === "user");
  });
}
