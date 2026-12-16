/**
 * components/chat/ExtensionUiChrome.tsx — 扩展的状态栏与挂件（EXT-UI-002）。
 *
 * pi 扩展在 RPC 模式下可以用 `ctx.ui.setStatus/setWidget` 往输入框上方/下方
 * 放一行状态或一段文本。这里消费 sessionEvents 写入 extensionUi store 的会话级
 * 状态；没有状态时完全不占布局。
 */

import { useExtensionUiStore } from '@/stores/extensionUi'

export interface ExtensionUiChromeProps {
  sessionId?: string
  /** above 额外渲染状态栏；below 只渲染 belowEditor 挂件。 */
  placement: 'above' | 'below'
}

export function ExtensionUiChrome({ sessionId, placement }: ExtensionUiChromeProps) {
  const ui = useExtensionUiStore((s) => (sessionId ? s.uiBySession[sessionId] : undefined))
  if (!sessionId || !ui) return null

  const statuses = placement === 'above' ? Object.entries(ui.statuses) : []
  const widgets = Object.entries(ui.widgets)
    .filter(([, widget]) => widget.placement === (placement === 'above' ? 'aboveEditor' : 'belowEditor'))
  if (statuses.length === 0 && widgets.length === 0) return null

  return (
    <div
      data-slot={`extension-ui-${placement}`}
      className="mx-4 mb-2 flex flex-col gap-1.5 empty:hidden"
    >
      {statuses.map(([key, text]) => (
        <div
          key={`status-${key}`}
          title={key}
          className="truncate rounded-md border border-border/70 bg-card px-2 py-1.5 font-mono text-micro text-muted-foreground"
        >
          {text}
        </div>
      ))}
      {widgets.map(([key, widget]) => (
        <div
          key={`widget-${key}`}
          data-widget-key={key}
          className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-border/70 bg-card px-3 py-2 font-mono text-micro leading-relaxed text-foreground/80 scrollbar-thin"
        >
          {widget.lines.join('\n')}
        </div>
      ))}
    </div>
  )
}
