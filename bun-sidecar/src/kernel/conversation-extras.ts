import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import {
  asksToRecall, conversationalText, declinesMemory, explicitlyRemembers,
  isSameAsBefore, isSocialStickerMoment, isStickerFollowUp, limitStickerMarkers, stickerRequest, withoutEvolutionExcerpt,
} from "../../../bun-shared/conversation-intent";
import { getStickerAiPreferences } from "../tools/stickers";
import { conversationAlreadyAnswers, previousTurnHasSticker } from "./conversation-references";

export const TURN_SCOPED_TOOLS: ReadonlySet<string> = new Set([
  "remember_memory", "search_memories", "merge_memories", "send_meme", "meme_list", "meme_manage",
]);

export function createConversationExtrasExtension(): InlineExtension {
  return {
    name: "maxma-conversation-extras",
    hidden: true,
    factory: (pi) => {
      let allowed = new Set<string>();
      const used = new Set<string>();
      let lastSocialStickerOpportunity = -3;
      let turn = 0;
      let remainingStickers = 0;
      let stickerHint = "";
      let reuseLast = false;
      pi.on("before_agent_start", (event, ctx) => {
        allowed = new Set();
        used.clear();
        turn++;
        remainingStickers = 0;
        stickerHint = "";
        const text = conversationalText(event.messageType === "user" ? event.prompt : "");
        reuseLast = isSameAsBefore(text);
        const available = new Set(pi.getAllTools().map((tool) => tool.name));
        const original = pi.getActiveTools();
        const keep = original.filter((name) => !TURN_SCOPED_TOOLS.has(name));
        const projectHistory = () => ctx.sessionManager.buildSessionProjection().messages;
        if (available.has("remember_memory") && explicitlyRemembers(text)) allowed.add("remember_memory");
        const merge = !declinesMemory(text) && /(?:合并|去重|整理)[^，。！？\n]{0,12}(?:重复记忆|记忆)|\b(?:merge|deduplicate) (?:my )?memor/i.test(text);
        const namedRecall = asksToRecall(text) && !reuseLast;
        if (available.has("search_memories") && (merge || (namedRecall && !conversationAlreadyAnswers(text, projectHistory())))) {
          allowed.add("search_memories");
        }
        if (available.has("merge_memories") && merge) allowed.add("merge_memories");

        if (available.has("send_meme") && text) {
          const settings = getStickerAiPreferences();
          const request = settings.enabled ? stickerRequest(text) : null;
          const followUp = settings.enabled && isStickerFollowUp(text) && previousTurnHasSticker(projectHistory());
          const social = settings.enabled && settings.gear !== "off" && !request &&
            !(event.messageType === "user" && event.images?.length) &&
            turn - lastSocialStickerOpportunity >= 3 &&
            isSocialStickerMoment(text, settings.gear === "active" || settings.gear === "always");
          if (request === "manage" && available.has("meme_manage")) allowed.add("meme_manage");
          if (request === "search") allowed.add(/列出|\blist\b/i.test(text) && available.has("meme_list") ? "meme_list" : "send_meme");
          if (request === "send" || request === "search" || followUp || social) {
            remainingStickers = settings.textOnly ? 0 : 1;
            stickerHint = settings.textOnly
              ? "可用一句自然的文字回应表情需求，不输出图片标记。"
              : followUp
                ? "接上一轮的表情语境，发一张不同的贴纸，直写 [表情: 短描述]。"
                : "合适时最多发一张贴纸，直写 [表情: 短描述]。贴纸只作回应或点缀；无需解释协议。";
            lastSocialStickerOpportunity = turn;
          }
        }

        const selected = [...keep, ...allowed];
        if (selected.length !== original.length || selected.some((name, index) => name !== original[index])) {
          pi.setActiveTools(selected);
        }
      });
      pi.on("message_end", ({ message }) => {
        if (message.role !== "assistant") return;
        const final = message.stopReason === "stop" || message.stopReason === "length";
        let changed = false;
        const content = message.content.map((part) => {
          if (part.type !== "text") return part;
          const text = limitStickerMarkers(part.text, () => {
            if (!final || remainingStickers === 0) return false;
            remainingStickers--;
            lastSocialStickerOpportunity = turn;
            return true;
          });
          if (text === part.text) return part;
          changed = true;
          return { ...part, text: text.trimEnd() };
        });
        if (changed) return { message: { ...message, content } };
      });
      pi.on("context", ({ messages }) => {
        // Historical directives are turn-local. Keep the current request's matching
        // excerpt and discard old automatic injections from the request body only.
        const latestUser = messages.findLastIndex((message) => message.role === "user");
        const context = messages.map((message, index) => {
          if (message.role !== "user" || typeof message.content === "string") return message;
          if (index === latestUser) {
            const note = stickerHint
              ? `[Maxma 本轮表情提示] ${stickerHint}`
              : reuseLast ? "[Maxma 本轮指代提示] 沿用当前话题最近明确的版本或做法。指代不清时，问一句是指哪一个。" : "";
            return note ? {
              ...message,
              content: [...message.content, { type: "text" as const, text: note }],
            } : message;
          }
          return {
            ...message,
            content: message.content.map((part) => part.type === "text"
              ? { ...part, text: withoutEvolutionExcerpt(part.text) }
              : part),
          };
        });
        return { messages: context };
      });
      pi.on("tool_call", (event) => {
        if (!TURN_SCOPED_TOOLS.has(event.toolName)) return;
        if (!allowed.has(event.toolName) || used.has(event.toolName)) {
          return { block: true, reason: "本轮无需调用该功能，请继续用当前对话作答。" };
        }
        used.add(event.toolName);
      });
    },
  };
}
