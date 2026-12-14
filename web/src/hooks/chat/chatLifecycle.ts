/**
 * hooks/chat/chatLifecycle.ts — 会话通道的延迟断连（从 useChat.ts 搬出，R13 D4）。
 *
 * 路由切走不等于任务结束：进行中的回合延迟断 WS，回来就取消；真正关标签页时
 * pagehide 立即 flush，避免留孤儿 agent。行为与拆分前逐字一致。
 */

import { disconnectSession, getChatStore } from './turnStore'

export const DISCONNECT_GRACE_MS = 60_000
const pendingDisconnects = new Map<string, ReturnType<typeof setTimeout>>()

export function cancelPendingDisconnect(sid: string): void {
  const timer = pendingDisconnects.get(sid)
  if (timer) {
    clearTimeout(timer)
    pendingDisconnects.delete(sid)
  }
}

export function scheduleDisconnect(sid: string): void {
  cancelPendingDisconnect(sid)
  const ch = getChatStore().channels.get(sid)
  if (!ch?.isStreaming && !ch?.isAwaitingUser) {
    disconnectSession(sid)
    return
  }
  pendingDisconnects.set(sid, setTimeout(() => {
    pendingDisconnects.delete(sid)
    disconnectSession(sid)
  }, DISCONNECT_GRACE_MS))
}

export function flushPendingDisconnects(): void {
  for (const sid of pendingDisconnects.keys()) disconnectSession(sid)
  pendingDisconnects.clear()
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPendingDisconnects)
}
