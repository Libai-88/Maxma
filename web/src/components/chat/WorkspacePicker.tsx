import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDown, Folder, FolderOpen, FolderPlus, Loader2, Monitor } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { useSetting } from '@/hooks/useSetting'
import {
  DEFAULT_WORKSPACE_KEY,
  DEFAULT_WORKSPACE_LABEL,
  buildWorkspaceOptions,
  currentWorkspaceKey,
  sameWorkspacePath,
  workspaceLabelForKey,
  workspaceName,
} from '@/lib/workspacePicker'
import { focusComposer } from '@/lib/newSession'
import { showToast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useChatStore } from '@/stores/chat'
import { useSessionStore } from '@/stores/session'
import type { WorkspaceRoot } from '@/types/workspace'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function WorkspacePicker({
  sessionId: sessionIdProp,
  align = 'start',
  className,
}: {
  sessionId?: string
  align?: 'start' | 'end'
  className?: string
}) {
  const workspaceRoot = useSetting<string>('workspace.root', '')
  const storeSessionId = useSessionStore((state) => state.sessionId)
  const sessions = useSessionStore((state) => state.sessions)
  const defaultCwd = useSessionStore((state) => state.defaultCwd)
  const bindWorkspace = useSessionStore((state) => state.bindWorkspace)
  const sessionId = sessionIdProp ?? storeSessionId
  const currentSession = sessions.find((session) => session.session_id === sessionId)
  const sessionCwd = currentSession?.cwd?.trim() ?? ''
  const channelHasContent = useChatStore((state) => {
    if (!sessionId) return false
    const channel = state.channels.get(sessionId)
    return Boolean(channel && (channel.turns.length > 0 || channel.currentTurn))
  })
  const hasConversation = (currentSession?.message_count ?? 0) > 0 || channelHasContent

  const [roots, setRoots] = useState<WorkspaceRoot[]>([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [manualPath, setManualPath] = useState('')
  const [manualError, setManualError] = useState('')

  const refreshRoots = useCallback(async () => {
    try {
      const response = await api.listWorkspaceRoots()
      setRoots(Array.isArray(response.roots) ? response.roots : [])
    } catch {
      // 最近列表不可用时仍可继续使用默认目录和手动输入。
    }
  }, [])

  useEffect(() => {
    void refreshRoots()
  }, [refreshRoots])

  const options = useMemo(
    () => buildWorkspaceOptions(workspaceRoot, roots, sessionCwd, defaultCwd),
    [workspaceRoot, roots, sessionCwd, defaultCwd],
  )
  const currentKey = useMemo(
    () => currentWorkspaceKey(workspaceRoot, sessionCwd, defaultCwd, roots),
    [workspaceRoot, sessionCwd, defaultCwd, roots],
  )
  const display = useMemo(
    () => workspaceLabelForKey(currentKey, options, roots),
    [currentKey, options, roots],
  )

  const applyWorkspace = async (
    targetKey: string,
    onError?: (message: string) => void,
  ): Promise<boolean> => {
    if (busy) return false
    setOpen(false)

    const matched = options.find((option) => sameWorkspacePath(option.key, targetKey))
    let targetCwd = targetKey === DEFAULT_WORKSPACE_KEY ? '' : (matched?.path || targetKey)
    if (targetCwd && defaultCwd && sameWorkspacePath(targetCwd, defaultCwd)) targetCwd = ''

    const alreadyHere = targetCwd
      ? sameWorkspacePath(sessionCwd || workspaceRoot, targetCwd)
      : currentKey === DEFAULT_WORKSPACE_KEY || (!sessionCwd && !workspaceRoot)

    if (alreadyHere) {
      if (workspaceRoot !== targetCwd) {
        try {
          await api.setSetting('workspace.root', targetCwd)
          window.dispatchEvent(new CustomEvent('maxma:setting-changed', {
            detail: { key: 'workspace.root', value: targetCwd },
          }))
          const label = targetCwd ? workspaceName(targetCwd) : DEFAULT_WORKSPACE_LABEL
          showToast(`默认工作区已设为「${label}」`, 'success')
        } catch (error) {
          const message = `保存默认工作区失败：${errorMessage(error)}`
          if (onError) onError(message)
          else showToast(message, 'error')
          return false
        }
      }
      focusComposer()
      return true
    }

    setBusy(true)
    try {
      const result = await bindWorkspace(targetCwd || null)
      if (!result) {
        const message = '正在创建会话，请稍后再切换工作区'
        if (onError) onError(message)
        else showToast(message, 'warning')
        return false
      }

      const persistedCwd = targetCwd ? (result.cwd || targetCwd) : ''
      try {
        await api.setSetting('workspace.root', persistedCwd)
        window.dispatchEvent(new CustomEvent('maxma:setting-changed', {
          detail: { key: 'workspace.root', value: persistedCwd },
        }))
      } catch (error) {
        showToast(`已切换工作区，但保存默认设置失败：${errorMessage(error)}`, 'warning')
      }

      await refreshRoots()
      const appliedLabel = persistedCwd ? workspaceName(persistedCwd) : DEFAULT_WORKSPACE_LABEL
      showToast(
        result.replacedEmpty
          ? `当前对话将使用「${appliedLabel}」`
          : `已在「${appliedLabel}」开启新对话`,
        'success',
      )
      focusComposer()
      return true
    } catch (error) {
      const message = `切换工作区失败：${errorMessage(error)}`
      if (onError) onError(message)
      else showToast(message, 'error')
      return false
    } finally {
      setBusy(false)
    }
  }

  const chooseFolder = async () => {
    setOpen(false)
    const bridge = typeof window !== 'undefined' ? window.maxmaDesktop : undefined
    if (bridge?.pickPath) {
      try {
        const picked = await bridge.pickPath('folder')
        if (picked.path) await applyWorkspace(picked.path)
      } catch (error) {
        showToast(`选择文件夹失败：${errorMessage(error)}`, 'error')
      }
      return
    }
    setManualPath(workspaceRoot || '')
    setManualError('')
    // 等菜单完成关闭和焦点归还后再弹对话框，避免焦点被菜单触发器抢回去。
    window.setTimeout(() => setManualOpen(true), 0)
  }

  const submitManualPath = async () => {
    const value = manualPath.trim()
    if (!value) {
      setManualError('请输入文件夹路径')
      return
    }
    setManualError('')
    const ok = await applyWorkspace(value, setManualError)
    if (ok) {
      setManualOpen(false)
      setManualPath('')
    }
  }

  return (
    <>
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) void refreshRoots()
        }}
      >
        <DropdownMenuTrigger
          data-slot="workspace-picker-trigger"
          aria-label={`工作区：${display.label}。点击切换工作区`}
          title={display.isDefault
            ? '当前工作区：Maxma 应用目录（便携版使用解压目录）'
            : `当前工作区：${display.fullPath || display.label}`}
          disabled={busy}
          className={cn(
            'flex h-7 max-w-[16rem] items-center gap-1.5 rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper-raised)] px-2.5 text-caption text-muted-foreground transition-colors duration-fast ease-standard outline-none hover:border-[var(--nd-rule-strong)] hover:bg-[var(--nd-paper)] hover:text-foreground focus-visible:border-[var(--nd-rule-strong)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/55 aria-expanded:border-[var(--nd-rule-strong)] aria-expanded:bg-[var(--nd-paper)] aria-expanded:text-foreground disabled:opacity-60',
            className,
          )}
        >
          {busy
            ? <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
            : <FolderOpen className="size-3.5 shrink-0" aria-hidden />}
          <span className="shrink-0 text-muted-foreground/80">工作区</span>
          <span className="min-w-0 truncate font-medium text-foreground">{display.label}</span>
          <ChevronDown className="size-3 shrink-0 opacity-60" aria-hidden />
        </DropdownMenuTrigger>

        <DropdownMenuContent
          side="top"
          align={align}
          className="w-80 max-w-[calc(100vw-2rem)] p-1.5"
        >
          <div className="px-2 pb-2 pt-1">
            <div className="text-ui font-medium text-foreground">选择工作区</div>
            <p className="mt-1 text-caption leading-relaxed text-muted-foreground">
              {hasConversation
                ? '切换后会开启一个新对话，当前对话会保留。'
                : 'Agent 会在所选文件夹中读取文件并运行命令。'}
            </p>
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup
            value={currentKey}
            onValueChange={(next) => void applyWorkspace(String(next))}
          >
            {options.map((option) => (
              <DropdownMenuRadioItem
                key={option.key}
                value={option.key}
                closeOnClick
                disabled={busy || !option.available}
                className="items-start py-2 pr-8 text-ui"
              >
                <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                  {option.kind === 'default'
                    ? <Monitor className="size-3.5" aria-hidden />
                    : <Folder className="size-3.5" aria-hidden />}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate font-medium text-foreground">{option.label}</span>
                  <span
                    className="truncate text-meta leading-snug text-muted-foreground"
                    title={option.hint}
                  >
                    {option.hint}
                  </span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={busy}
            onClick={() => void chooseFolder()}
            className="gap-2 py-2 text-ui"
          >
            <FolderPlus className="size-3.5 text-muted-foreground" aria-hidden />
            <span>选择其他文件夹…</span>
            <span className="ml-auto text-meta text-muted-foreground">浏览</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog
        open={manualOpen}
        onOpenChange={(next) => {
          if (busy) return
          setManualOpen(next)
          if (!next) setManualError('')
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>选择工作区文件夹</DialogTitle>
            <DialogDescription>
              输入本机文件夹的完整路径。Agent 将在这个文件夹里读取文件和运行命令。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label className="text-caption font-medium text-foreground" htmlFor="workspace-path-input">
              文件夹路径
            </label>
            <Input
              id="workspace-path-input"
              value={manualPath}
              onChange={(event) => {
                setManualPath(event.target.value)
                if (manualError) setManualError('')
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !busy && manualPath.trim()) {
                  event.preventDefault()
                  void submitManualPath()
                }
              }}
              disabled={busy}
              autoFocus
              spellCheck={false}
              placeholder="例如 D:\\Projects\\my-app"
            />
            {manualError ? (
              <p className="text-caption leading-relaxed text-destructive" role="alert">
                {manualError}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => setManualOpen(false)}
            >
              取消
            </Button>
            <Button
              disabled={busy || !manualPath.trim()}
              onClick={() => void submitManualPath()}
            >
              {busy
                ? <Loader2 className="size-4 animate-spin" aria-hidden />
                : <FolderOpen className="size-4" aria-hidden />}
              使用此文件夹
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
