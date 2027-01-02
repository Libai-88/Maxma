// These checks operate on user-authored requests, never on model output or attachments.
export const EVOLUTION_CONTEXT_PREFIX = "\n\n[Maxma 行为偏好";
const CODE_OR_STICKER = /^`{3}[^\n]*\n[\s\S]*?(?:^[ \t]*`{3}[^\n]*$|(?![\s\S]))|`[^`\n]+`|(\[表情(?:包)?[:：]\s*[^\]\n]+\]|<sticker:[^<>\s]+>)/gm;

export function stickerMarkers(text: string) {
  if (!text.includes("[表情") && !text.includes("<sticker:")) return [];
  return Array.from(text.matchAll(CODE_OR_STICKER)).filter((match) => match[1] !== undefined);
}

export function limitStickerMarkers(text: string, keep: () => boolean): string {
  if (!text.includes("[表情") && !text.includes("<sticker:")) return text;
  return text.replace(CODE_OR_STICKER, (raw, marker: string | undefined) => marker && !keep() ? "" : raw);
}

export function replaceStickerMarkers(text: string, map: ReadonlyMap<string, string>): string {
  return text.replace(CODE_OR_STICKER, (raw, marker: string | undefined) => marker ? map.get(marker) ?? raw : raw);
}

export function withoutEvolutionExcerpt(text: string): string {
  return text.includes(EVOLUTION_CONTEXT_PREFIX)
    ? text.replace(/\n\n\[Maxma 行为偏好[^\n]*\](?:\n- [^\n]*)+/g, "")
    : text;
}

export function conversationalText(message: string): string {
  return message.split(EVOLUTION_CONTEXT_PREFIX, 1)[0]!
    .replace(/^\s*```[^\n]*\n[\s\S]*?(?:^[ \t]*```[^\n]*$|(?![\s\S]))/gm, "")
    .replace(/^\s*>[^\n]*/gm, "")
    .replace(/<file(?:\s[^>]*)?>[\s\S]*?<\/file>/gi, " ")
    .replace(/`[^`\n]*`|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/g, " ")
    .trim();
}

export function hasTemporaryScope(text: string): boolean {
  return /(?:这次|这条|这轮|本次|当前这次|临时|只在这里|只用于|\b(?:just this time|for this (?:reply|turn|request)|temporarily)\b)/i.test(text);
}

export function declinesMemory(text: string): boolean {
  return /(?:不用|别|不要|无需|不必|禁止|不想让你)[^，。！？\n]{0,8}(?:记住|记下|保存|调用记忆|查记忆|读记忆|记录|长期记忆)|(?:不使用|不用|别用|不要用)(?:你的|长期)?记忆|\b(?:don't|do not|never|no need to)\s+(?:remember|save|store|use (?:your |my )?memor)/i.test(text);
}

export function explicitlyRemembers(text: string): boolean {
  return !hasTemporaryScope(text) && !declinesMemory(text) &&
    /(?:^|[，。；;！!\n])\s*(?:那(?:就)?|也|顺便|可以|麻烦(?:你)?|帮我|请(?:你)?|你)?\s*(?:记住|记下|记一下|记着|存到(?:长期)?记忆|加入(?:长期)?记忆)\s*[^吗么\s？?]|\b(?:please (?:remember|save)|remember (?:that|this|my)|save (?:that|this) (?:in|to) memory)\b/i.test(text) &&
    !/(?:记住|记下|记一下)(?:了|了吗|这个吗|吗|怎么|什么是)|(?:这个|它|这件事)怎么记住/.test(text);
}

export function asksToRecall(text: string): boolean {
  if (declinesMemory(text) || /刚才|刚刚|上面|本(?:轮|对话|会话)|这(?:条|轮|个对话)|\b(?:just said|above|this (?:chat|turn))\b/i.test(text)) return false;
  return /(?:查(?:一下|查|找)?|翻(?:一下|翻)?|看看|调出|搜索|列出|用|按|照)[^，。！？\n]{0,8}(?:长期记忆|以前的记忆|我的记忆|你记住的|记忆里|上次存的)|(?:^|[。！\n])\s*(?:你)?(?:还)?记得(?:我|我们|上次|之前)|(?:按|照|沿用|接着|用)(?:我|我们)?(?:上次|之前|一贯|惯用|平时)[^，。！？\n]{0,16}(?:格式|模板|习惯|要求|设置|约定|做法|风格|方案|单位)|\b(?:recall|search (?:my |your )?memor(?:y|ies)|what do you (?:remember|know) about|do you (?:still )?remember|use (?:my|our) (?:usual|previous))\b/i.test(text);
}

/** A bare reference needs an antecedent. It is never a search across all memories. */
export function isSameAsBefore(text: string): boolean {
  return /^(?:(?:那(?:就)?|这次|这回|这轮)[，,]?\s*)?(?:还是)?(?:(?:按|照|用|就用|就按|沿用)(?:我|我们)?(?:上次|之前|刚才|刚刚|前面|原先)(?:的)?(?:那(?:个|套|版|种|份)(?:方案|版本|做法|模板|格式)?|原样)?(?:来|做|办|写)?|(?:和|跟)(?:上次|之前|刚才)(?:的)?一样|同上|照旧|same as (?:last time|before)|use the same one)[吧呀啊。！!？?\s]*$/i.test(text);
}

export function isStickerFollowUp(text: string): boolean {
  return /^(?:那(?:就)?[，,]?\s*)?(?:(?:再(?:给我)?(?:来|发|回|给)(?:一)?[张个枚](?:别的|不一样的)?|换(?:一)?[张个]|(?:还有|再来)(?:别的|不一样的)(?:吗)?)|(?:one more|another one|send (?:me )?another))[吧呀啊。！!？?~～\s]*$/i.test(text);
}

export function stickerRequest(text: string): "send" | "search" | "manage" | null {
  if (/(?:别|不用|不要|不必|不发|无需|禁止)[^，。！？\n]{0,9}(?:表情|贴纸|动图)|\b(?:don't|do not|no)\b[^.!?\n]{0,24}\b(?:stickers?|memes?|gifs?)\b/i.test(text)) return null;
  if (/^(?:怎么|如何|为什么)|(?:表情|贴纸)(?:系统|功能|协议|接口)|(?:写|举|解释|翻译)[^，。！？\n]{0,5}(?:示例|文档|代码)/.test(text)) return null;
  if (/(?:导入|收录|更新|整理)[^，。！？\n]{0,18}(?:图库|表情包|贴纸库)/.test(text)) return "manage";
  if (/(?:搜|找|看看|列出|挑)[^，。！？\n]{0,24}(?:表情包|贴纸|动图)|\b(?:find|search for|list)\b[^.!?\n]{0,36}\b(?:stickers?|memes?|gifs?)\b/i.test(text)) return "search";
  if (/(?:来|发|回|给|用|配|丢)(?:我|你|一个|一张|几个|张|个|点|点儿|一下|个能|个适合)?[^，。！？\n]{0,16}(?:表情包|贴纸|动图|表情(?=[吧啊呀！!。\s]|$))|\b(?:send|give|reply with)\b[^.!?\n]{0,36}\b(?:sticker|meme|gif)\b/i.test(text)) return "send";
  return null;
}

export function isSocialStickerMoment(text: string, morePlayful: boolean): boolean {
  if (!text || text.length > 36 || /(?:但|可是|不过|怎么办|帮我|别|不用|不要|难受|去世|生病|受伤|焦虑|崩溃|失业|退款|报错|讽刺|[？?])/.test(text)) return false;
  return /^(?:(?:哈|嘿|嘻){3,}|(?:笑死我了|太好笑了|太好啦|太棒啦|好耶|耶|我(?:终于)?(?:考|过|赢|中|成功)了|(?:我)?(?:上岸|录取|通关)了|(?:yay|we did it|i (?:passed|won))))[！!。~～\s😂🤣🎉🥳]*$/i.test(text) ||
    (morePlayful && /^(?:谢啦|谢了|晚安啦|早呀|笑死|哈哈|太好了|搞定啦|谢谢你啦)[！!。~～\s😂🤣🎉🥳]*$/.test(text));
}
