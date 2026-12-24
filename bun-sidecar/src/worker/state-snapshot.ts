import type { PiBridgeIo, PiSessionRecord } from "../kernel/bridge/shared";

export interface SessionStateMirrorPayload {
  isStreaming: boolean;
  isBashRunning: boolean;
  isIdle: boolean;
  pendingApprovals: number;
  pendingExtensionUi: number;
  pendingAskUser?: boolean;
  currentGuard: boolean;
  model?: string;
  messageCount: number;
  sessionName: string;
  preview: string;
}

function previewOfFirstUser(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  for (const raw of messages) {
    const m = raw as { role?: unknown; content?: unknown } | null;
    if (!m || m.role !== "user") continue;
    if (typeof m.content === "string") return m.content.slice(0, 160);
    if (Array.isArray(m.content)) {
      const texts = m.content.map((b) => (b && typeof (b as { text?: unknown }).text === "string" ? String((b as { text: string }).text) : "")).filter(Boolean);
      if (texts.length) return texts.join(" ").slice(0, 160);
    }
  }
  return "";
}

export function buildSessionStateMirror(record: PiSessionRecord): SessionStateMirrorPayload {
  const session = record.session as unknown as {
    isStreaming?: boolean;
    isBashRunning?: boolean;
    isIdle?: boolean;
    messages?: unknown;
    sessionName?: unknown;
    model?: { id?: string; name?: string } | string | null;
  };
  const model = typeof session.model === "string" ? session.model
    : session.model && typeof session.model.id === "string" ? session.model.id
      : session.model && typeof session.model.name === "string" ? session.model.name : undefined;
  return {
    isStreaming: Boolean(session.isStreaming),
    isBashRunning: Boolean(session.isBashRunning),
    isIdle: Boolean(session.isIdle ?? !session.isStreaming),
    pendingApprovals: record.approvalGate?.pendingCount?.() ?? 0,
    pendingExtensionUi: record.extensionUi?.pendingCount?.() ?? 0,
    currentGuard: Boolean(record.currentGuard),
    ...(model ? { model } : {}),
    messageCount: Array.isArray(session.messages) ? session.messages.length : 0,
    sessionName: typeof session.sessionName === "string" ? session.sessionName.slice(0, 120) : "",
    preview: previewOfFirstUser(session.messages),
  };
}

export const SESSION_STATE_MIRROR_EVENT = "session_state_mirror";

/**
 * 向 stdout 推送轻量状态镜像：状态变化立即发，稳态每 intervalMs 心跳一次。
 * 返回停止函数（unsubscribe 后不再发送）。
 */
export function startSessionStateMirror(
  io: Pick<PiBridgeIo, "sendEvent">,
  sessionId: string,
  record: PiSessionRecord,
  intervalMs = 1000,
): () => void {
  let lastSerialized = "";
  const push = (force = false) => {
    try {
      const payload = buildSessionStateMirror(record);
      const serialized = JSON.stringify(payload);
      if (!force && serialized === lastSerialized) return;
      lastSerialized = serialized;
      io.sendEvent(sessionId, { type: SESSION_STATE_MIRROR_EVENT, payload: payload as unknown as Record<string, unknown> });
    } catch {
      // 镜像失败不影响引擎主流程
    }
  };
  push(true);
  const timer = setInterval(() => push(true), Math.max(100, intervalMs));
  if (typeof timer.unref === "function") timer.unref();
  return () => clearInterval(timer);
}
