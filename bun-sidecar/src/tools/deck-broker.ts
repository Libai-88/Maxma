/**
 * 演示命令的进程内回执表：Agent 工具发 deck_command 后挂起，
 * 前端在真实 DeckPane 上执行并回 deck_agent_result。
 */
import crypto from "node:crypto";

export interface DeckCommandReply {
  ok: boolean;
  result?: unknown;
  error?: string;
}

export type DeckCommandAction = "create" | "read" | "apply" | "export" | "import" | "render" | "icons";

interface PendingDeckCommand {
  sessionId: string;
  resolve: (reply: DeckCommandReply) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 20_000;

export class DeckCommandBroker {
  private readonly pending = new Map<string, PendingDeckCommand>();

  request(
    sessionId: string,
    action: DeckCommandAction,
    args: Record<string, unknown>,
    sendEvent: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<DeckCommandReply> {
    const requestId = crypto.randomUUID().replace(/-/g, "");
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve({
          ok: false,
          error:
            `演示命令 ${action} 超时（${Math.round(timeoutMs / 1000)}s）。` +
            "请确认 Maxma 窗口已打开、当前会话的右侧工作台可用后重试。",
        });
      }, timeoutMs);
      this.pending.set(requestId, { sessionId, resolve, timer });
      try {
        sendEvent(sessionId, {
          type: "deck_command",
          payload: { request_id: requestId, action, args },
        });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        resolve({ ok: false, error: `演示命令发送失败：${String(error)}` });
      }
    });
  }

  resolve(sessionId: string, payload: unknown): boolean {
    if (!payload || typeof payload !== "object") return false;
    const record = payload as { request_id?: unknown; result?: unknown; error?: unknown };
    if (typeof record.request_id !== "string" || !record.request_id) return false;
    const pending = this.pending.get(record.request_id);
    if (!pending || pending.sessionId !== sessionId) return false;
    this.pending.delete(record.request_id);
    clearTimeout(pending.timer);
    if (typeof record.error === "string" && record.error) {
      pending.resolve({ ok: false, error: record.error.slice(0, 4_000) });
    } else {
      pending.resolve({ ok: true, result: record.result });
    }
    return true;
  }

  cancelSession(sessionId: string): void {
    for (const [requestId, pending] of this.pending) {
      if (pending.sessionId !== sessionId) continue;
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: "会话已结束，演示命令取消" });
      this.pending.delete(requestId);
    }
  }

  get size(): number {
    return this.pending.size;
  }
}

export const deckCommandBroker = new DeckCommandBroker();
