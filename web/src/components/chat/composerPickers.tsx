/**
 * composerPickers — 输入框的浮层：附件菜单、链接输入条、`@` 工具提及、`/` 斜杠命令。
 *
 * 从 ChatInput 抽出来：这四块是纯展示 + 回调，状态全在父级。抽走之后 ChatInput
 * 只剩输入状态机与发送，体量回到棘轮允许的范围。
 *
 * ⚠️ listbox 的 `id` 与 `role` 是无障碍契约：父级用 `aria-controls` /
 * `aria-activedescendant` 指过来，`_ui-chat-driver.cjs` 也按 aria 钩子找元素。
 * 改 id 要同步改那边。
 */
import { FileText, FolderOpen, Link2, Paperclip, Sticker, X } from 'lucide-react'
import { useEffect, useRef } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { focusRing, interactive } from '@/lib/ui'

export interface ToolMention {
  name: string
  label?: string
  description?: string
  /** tool = 工具提及；file = 工作区文件路径提及（pi 的 @ 文件补全）。 */
  kind?: 'tool' | 'file'
  /** 文件项的真实相对路径；工具项为空。 */
  path?: string
}

export interface SlashCandidate {
  name: string
  description: string
  usage?: string
  source?: 'local' | 'template' | 'extension' | 'skill'
}

export const AT_LIST_ID = 'composer-at-list'
export const SLASH_LIST_ID = 'composer-slash-list'
export const atOptionId = (index: number) => `composer-at-${index}`
export const slashOptionId = (index: number) => `composer-slash-${index}`

/** 附件类型菜单：一项一个动作，父级只提供回调。 */
export function AttachMenu({
  onPickImage,
  onPickFile,
  onPickFolder,
  onAddLink,
  onPickSticker,
  canReferenceLocal,
  onDismiss,
}: {
  onPickImage: () => void
  onPickFile: () => void
  onPickFolder: () => void
  onAddLink: () => void
  onPickSticker: () => void
  canReferenceLocal: boolean
  onDismiss: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => { menuRef.current?.querySelector('button')?.focus() }, [])
  const items = [
    { key: 'upload', icon: Paperclip, label: '上传文件或图片', run: onPickImage },
    ...(canReferenceLocal ? [
      { key: 'file', icon: FileText, label: '引用本地文件', run: onPickFile },
      { key: 'folder', icon: FolderOpen, label: '引用文件夹', run: onPickFolder },
    ] : []),
    { key: 'link', icon: Link2, label: '链接', run: onAddLink },
    { key: 'sticker', icon: Sticker, label: '表情', run: onPickSticker },
  ]
  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="附件类型"
      className="composer-popover-panel absolute bottom-full left-0 z-30 mb-2 w-48 rounded-xl bg-popover p-2 ring-1 ring-foreground/10 shadow-popover"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onDismiss()
          return
        }
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        const buttons = [...event.currentTarget.querySelectorAll('button')]
        const index = buttons.findIndex((button) => button === document.activeElement)
        event.preventDefault()
        buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
      }}
    >
      {items.map(({ key, icon: Icon, label, run }) => (
        <button
          key={key}
          type="button"
          role="menuitem"
          onClick={run}
          className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui', interactive, focusRing, 'hover:bg-accent/60')}
        >
          <Icon className="size-3.5" /> {label}
        </button>
      ))}
    </div>
  )
}

/** 链接输入条：回车添加、Esc 取消。 */
export function LinkInputPopover({
  value,
  onChange,
  onAdd,
  onCancel,
}: {
  value: string
  onChange: (value: string) => void
  onAdd: () => void
  onCancel: () => void
}) {
  return (
    <div className="absolute bottom-full left-0 z-30 mb-2 flex w-full max-w-md items-center gap-2 rounded-xl bg-popover p-3">
      <input
        autoFocus
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') onAdd()
          if (event.key === 'Escape') onCancel()
        }}
        placeholder="粘贴链接，例如 https://example.com/a"
        className={cn('min-w-0 flex-1 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-2 font-mono text-micro', focusRing)}
        aria-label="链接地址"
      />
      <Button size="sm" onClick={onAdd}>添加</Button>
      <Button variant="ghost" size="icon-sm" aria-label="取消添加链接" onClick={onCancel}><X /></Button>
    </div>
  )
}

/** `@` 补全：工作区文件 + 工具提及。 */
export function AtMentionList({
  matches,
  active,
  onHover,
  onPick,
}: {
  matches: readonly ToolMention[]
  active: number
  onHover: (index: number) => void
  onPick: (mention: ToolMention) => void
}) {
  return (
    <div role="listbox" id={AT_LIST_ID} aria-label="文件与工具提及" className="composer-list-enter absolute bottom-full left-0 right-0 z-30 mb-2 max-h-56 overflow-y-auto scrollbar-thin rounded-xl bg-popover p-2 ring-1 ring-foreground/10 shadow-popover">
      {matches.map((tool, index) => (
        <button
          key={`${tool.kind ?? 'tool'}:${tool.path ?? tool.name}`}
          type="button"
          role="option"
          id={atOptionId(index)}
          aria-selected={index === active}
          data-active={index === active ? 'true' : undefined}
          className={cn('flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui', interactive, focusRing, 'hover:bg-accent/50 aria-selected:bg-accent')}
          onMouseEnter={() => { if (index !== active) onHover(index) }}
          onClick={() => onPick(tool)}
        >
          <span className="font-mono text-meta">@{tool.name}</span>
          <span className="truncate text-muted-foreground">{tool.label || tool.description || ''}</span>
          {tool.kind === 'file' && (
            <span className="ml-auto shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">文件</span>
          )}
        </button>
      ))}
    </div>
  )
}

/** `/` 斜杠命令补全（含 pi 发现的提示词模板，带「模板」标记）。 */
export function SlashCommandList({
  matches,
  active,
  onHover,
  onPick,
}: {
  matches: readonly SlashCandidate[]
  active: number
  onHover: (index: number) => void
  onPick: (name: string) => void
}) {
  return (
    <div role="listbox" id={SLASH_LIST_ID} aria-label="斜杠命令" className="composer-list-enter absolute bottom-full left-0 right-0 z-30 mb-2 max-h-64 overflow-y-auto scrollbar-thin rounded-xl bg-popover p-2 ring-1 ring-foreground/10 shadow-popover">
      {matches.map((command, index) => (
        <button
          key={command.name}
          type="button"
          role="option"
          id={slashOptionId(index)}
          aria-selected={index === active}
          className={cn('flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui', interactive, focusRing, 'hover:bg-accent/50 aria-selected:bg-accent')}
          onMouseEnter={() => { if (index !== active) onHover(index) }}
          onClick={() => onPick(command.name)}
        >
          <span className="font-mono text-meta">/{command.name}</span>
          <span className="truncate text-muted-foreground">{command.description}</span>
          {command.source === 'template' ? (
            <span className="ml-auto shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">模板</span>
          ) : command.source === 'extension' ? (
            <span className="ml-auto shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">扩展</span>
          ) : command.source === 'skill' ? (
            <span className="ml-auto shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">技能</span>
          ) : null}
        </button>
      ))}
      <div className="px-2 pt-1 font-mono text-micro text-muted-foreground">↑↓ 选择 · Tab 采用 · Esc 收起</div>
    </div>
  )
}
