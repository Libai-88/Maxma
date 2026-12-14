import { useSessionStore } from '@/stores/session'
import { sessionTitle } from '@/lib/sessionMeta'

/**
 * 对话页头：会话标题 + 右侧操作插槽（工作台开关、更多菜单）。
 *
 * 标题口径与并行标签、会话抽屉共用 `sessionTitle`（lib/sessionMeta.ts）：
 * 名字 → 内置名 → 首条消息 → 新会话/id。三处显示同一个名字，用户才不会以为换了个会话。
 *
 * 高度收到 44px：标签条已经在上方显示同一个会话名，这里再占 64px 就是两行重复；
 * 眉标（`session`）也去掉了——它不携带信息，只是旧版排版留下的装饰。
 */
export function ChatHeader({ children }: { children?: React.ReactNode }) {
  const sessions = useSessionStore((s) => s.sessions)
  const sessionId = useSessionStore((s) => s.sessionId)
  const current = sessions.find((s) => s.session_id === sessionId)
  const title = sessionTitle(current ?? (sessionId ? { session_id: sessionId } : null))

  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b border-[var(--nd-rule)] px-4">
      <div className="flex min-w-0 items-center gap-2.5">
        <h1 className="min-w-0 truncate text-ui font-medium leading-tight" title={title}>{title}</h1>
        {current?.is_const && <span className="shrink-0 font-mono text-micro text-muted-foreground">固定</span>}
      </div>
      <div className="ml-auto flex items-center gap-1">{children}</div>
    </header>
  )
}
