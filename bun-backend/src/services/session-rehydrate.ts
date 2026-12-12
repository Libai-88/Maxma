/**
 * services/session-rehydrate.ts — WS 重连后的会话自动复活。
 *
 * 真机实测的 bug（2026-12-11）：后端重启/进程被杀后重启，浏览器 WS 会自动重连，
 * 但内核的 hub.sessions 是空内存表；前端带着 localStorage 里的旧 sid 发消息，
 * handlePiSessionRpc 直接报「会话不存在」。用户看到的是「回复未完成 + 会话不存在」，
 * 明明磁盘上的 JSONL 还在、历史列表也能看到。
 *
 * 修法：在把 RPC 交给内核前，若 sid 不在内存表里，就用 `resume_session_id` 调一次
 * create_session（pi 会从 JSONL 恢复到新 AgentSession），再继续原 RPC。
 * 只对「磁盘上确实有这个会话」才做，避免把任何乱填的 sid 变成新会话。
 */

import { handlePiCreateSession, type PiBridgeIo } from "../../../bun-sidecar/src/kernel/bridge-pi";
import { findPersistedSession, normalizeSessionId } from "../../../bun-sidecar/src/kernel/session-catalog";
import { maxmaDataRoot } from "../../../bun-sidecar/src/kernel/project-paths";
import { withAgentWorkspaceDefaults } from "./agent-workspace";

export interface RehydrateDeps {
  sessions: Map<string, unknown>;
  pendingPlans: Map<string, unknown>;
}

/** 并发复活同一 sid 只跑一次；成功后清掉，失败也清掉以便下次重试。 */
const inFlight = new Map<string, Promise<{ ok: boolean; error?: string }>>();
/** 引擎挂住时不能让 HTTP/WS 永远悬挂（前端 30s abort 后重试会叠加）。 */
const REHYDRATE_TIMEOUT_MS = 20_000;

/** 仅供测试清理：reset 后下次复活重新开始。 */
export function resetRehydrateForTest(): void {
  inFlight.clear();
}

/**
 * 确保 sid 在内存会话表里。返回 ok=false 时不该继续派发原 RPC。
 * 不缓存失败：下一次消息仍可重试（例如后端刚重启、磁盘还没刷完）。
 */
export function ensureLiveSession(deps: RehydrateDeps, sidRaw: string): Promise<{ ok: boolean; error?: string }> {
  const sid = normalizeSessionId(sidRaw);
  if (!sid) return Promise.resolve({ ok: false, error: "无效的会话 ID" });
  if (deps.sessions.has(sid)) return Promise.resolve({ ok: true });

  const persisted = findPersistedSession(sid, maxmaDataRoot());
  if (!persisted) return Promise.resolve({ ok: false, error: `会话不存在：${sid}` });

  const running = inFlight.get(sid);
  if (running) return running;

  const task = new Promise<{ ok: boolean; error?: string }>((resolve) => {
    let settled = false;
    const done = (result: { ok: boolean; error?: string }) => {
      if (!settled) { settled = true; resolve(result); }
    };
    const io: PiBridgeIo = {
      send: (_id, _result) => done({ ok: true }),
      sendError: (_id, message) => done({ ok: false, error: String(message) }),
      sendEvent: () => { /* 恢复期间的事件不需要推给前端：原 RPC 紧接着会接管 */ },
    };
    void handlePiCreateSession(
      { io, sessions: deps.sessions as never, pendingPlans: deps.pendingPlans as never },
      withAgentWorkspaceDefaults({ resume_session_id: sid }),
      0,
    );
  });
  // 20s 超时：create_session 是异步的（loadExtensions / SessionManager.open），
  // 引擎挂住时前端 30s abort 后会重试，不能让复活 Promise 永远悬挂。
  const guarded = Promise.race([
    task,
    new Promise<{ ok: boolean; error?: string }>((resolve) =>
      setTimeout(() => resolve({ ok: false, error: `会话恢复超时：${sid}` }), REHYDRATE_TIMEOUT_MS),
    ),
  ]).then((result) => {
    inFlight.delete(sid);
    return result;
  });
  inFlight.set(sid, guarded);
  return guarded;
}
