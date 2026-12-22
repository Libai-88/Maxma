/**
 * 通用提问工具：让 Agent 在动手前用选项/确认卡与用户对齐需求。
 * 复用前端已有的 ask_user 事件卡与 user_response RPC；超时或会话关闭则返回空。
 */
import crypto from "node:crypto";

import type { MaxmaToolContent, MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";

export type AskUserMode = "single_choice" | "multi_choice" | "confirm" | "qa";

interface PendingQuestion {
  sessionId: string;
  resolve: (answer: string | string[] | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, PendingQuestion>();
const TIMEOUT_MS = 10 * 60 * 1000;

export interface AskUserRequest {
  sessionId: string;
  toolName: string;
  toolCallId?: string;
  question: string;
  mode: AskUserMode;
  options?: string[];
  detail?: string;
  sendEvent: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void;
}

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `ask-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function requestUserAnswer(request: AskUserRequest): Promise<string | string[] | null> {
  const interactionId = newId();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(interactionId);
      resolve(null);
    }, TIMEOUT_MS);
    pending.set(interactionId, { sessionId: request.sessionId, resolve, timer });
    try {
      request.sendEvent(request.sessionId, {
        type: "ask_user",
        payload: {
          tool_name: request.toolName,
          ...(request.toolCallId ? { tool_call_id: request.toolCallId } : {}),
          question: request.question,
          mode: request.mode,
          options: request.options ?? [],
          interaction_id: interactionId,
          ...(request.detail ? { detail: request.detail } : {}),
        },
      });
    } catch {
      clearTimeout(timer);
      pending.delete(interactionId);
      resolve(null);
    }
  });
}

/** user_response RPC 到达：先兑现通用提问，再落到工具审批。 */
export function resolveUserAnswer(interactionId: string, response: string | string[]): boolean {
  const entry = pending.get(interactionId);
  if (!entry) return false;
  clearTimeout(entry.timer);
  pending.delete(interactionId);
  entry.resolve(response);
  return true;
}

export function rejectPendingAskUser(sessionId?: string, _reason = "session closed"): void {
  for (const [id, entry] of pending) {
    if (sessionId && entry.sessionId !== sessionId) continue;
    clearTimeout(entry.timer);
    pending.delete(id);
    entry.resolve(null);
  }
}

export function askUserTool(context: {
  sessionId: string;
  sendEvent: AskUserRequest["sendEvent"];
}): MaxmaToolDescriptor {
  return {
    name: "ask_user",
    label: "向用户提问",
    description:
      "向用户提问以对齐需求（暂停等回答）。mode=single_choice（需 options）/multi_choice/confirm/qa；只问会改变结果的关键问题。",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string" },
        mode: { type: "string", enum: ["single_choice", "multi_choice", "confirm", "qa"] },
        options: { type: "array", items: { type: "string" }, maxItems: 8 },
      },
      required: ["question"],
      additionalProperties: false,
    },
    approval: "read",
    async execute(toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = rawParams && typeof rawParams === "object" && !Array.isArray(rawParams)
        ? rawParams as Record<string, unknown>
        : {};
      const question = typeof params.question === "string" ? params.question.trim().slice(0, 2000) : "";
      if (!question) {
        return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: "question 不能为空" }) }] };
      }
      const rawOptions = Array.isArray(params.options)
        ? params.options.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean)
        : [];
      const modeInput = params.mode;
      const mode: AskUserMode = modeInput === "multi_choice" || modeInput === "confirm" || modeInput === "qa"
        ? modeInput
        : rawOptions.length > 0 ? "single_choice" : "qa";
      const options = mode === "confirm"
        ? (rawOptions.length >= 2 ? rawOptions : ["确认", "取消"])
        : rawOptions;
      const answer = await requestUserAnswer({
        sessionId: context.sessionId,
        toolName: "ask_user",
        toolCallId,
        question,
        mode,
        options,
        ...(typeof params.detail === "string" && params.detail.trim() ? { detail: params.detail.trim().slice(0, 1000) } : {}),
        sendEvent: context.sendEvent,
      });
      const content: MaxmaToolContent[] = [{
        type: "text",
        text: JSON.stringify(answer === null
          ? { ok: false, timedOut: true, error: "用户未在 10 分钟内回答" }
          : { ok: true, mode, answer }),
      }];
      return { content };
    },
  };
}
