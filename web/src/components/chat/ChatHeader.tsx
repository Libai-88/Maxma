import { useSessionStore } from '@/stores/session'
import { sessionTitle } from '@/lib/sessionMeta'

/**
 * 对话页头：会话标题 + 右侧操作插槽（工作台开关、更多菜单）。
 *
 * 标题口径与并行标签、会话抽屉共用 `sessionTitle`（lib/sessionMeta.ts）：
 * 名字 → 内置名 → 首条消息 → 新会话/id。三处显示同一个名字，用户才不会以为换了个会话。
 */
export function ChatHeader({ children }: { children?: React.ReactNode }) {
  const sessions = useSessionStore((s) => s.sessions)
  const sessionId = useSessionStore((s) => s.sessionId)
  const current = sessions.find((s) => s.session_id === sessionId)
  const title = sessionTitle(current ?? (sessionId ? { session_id: sessionId } : null))

  return (
    <header className="flex h-16 shrink-0 items-end gap-3 border-b border-[var(--nd-rule-strong)] px-5 pb-2">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="min-w-0">
          <span className="nd-eyebrow">session</span>
          <h1 className="mt-0.5 truncate text-body font-medium leading-tight">{title}</h1>
        </div>
        {current?.is_const && <span className="font-mono text-micro text-muted-foreground">固定</span>}
      </div>
      <div className="ml-auto flex items-center gap-1">{children}</div>
    </header>
  )
}
