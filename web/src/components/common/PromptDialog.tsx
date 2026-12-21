/**
 * 文本输入对话框，替代 window.prompt。
 *
 * 与 ConfirmDialog 同一套 store 模式：调用方 `await promptAction(...)` 拿到
 * 用户输入（取消时得到 null）。原生 prompt 在 Electron 里样式不可控、
 * 且在打包后可能被禁用，所以统一走自绘对话框。
 */
import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

export interface PromptOptions {
  title?: string
  message?: string
  placeholder?: string
  defaultValue?: string
  confirmText?: string
  cancelText?: string
}

interface PromptState {
  visible: boolean
  options: PromptOptions
  resolve: ((value: string | null) => void) | null
  show: (options: PromptOptions) => Promise<string | null>
  respond: (value: string | null) => void
}

const usePromptStore = create<PromptState>((set, get) => ({
  visible: false,
  options: {},
  resolve: null,
  show: (options) => {
    // 上一个未决的输入按取消处理，避免悬挂的 Promise。
    const prev = get().resolve
    if (prev) prev(null)
    const { promise, resolve } = Promise.withResolvers<string | null>()
    set({ options, visible: true, resolve })
    return promise
  },
  respond: (value) => {
    const resolve = get().resolve
    set({ visible: false, resolve: null })
    resolve?.(value)
  },
}))

/** 例：const name = await promptAction({ title: '新建文件', placeholder: 'example.ts' }) */
export function promptAction(options: PromptOptions): Promise<string | null> {
  return usePromptStore.getState().show(options)
}

export function PromptDialog() {
  const visible = usePromptStore((s) => s.visible)
  const options = usePromptStore((s) => s.options)
  const respond = usePromptStore((s) => s.respond)
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!visible) return
    setValue(options.defaultValue ?? '')
    // 打开即聚焦并全选，改名时直接覆盖输入。
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [visible, options.defaultValue])

  const submit = () => {
    const trimmed = value.trim()
    if (!trimmed) return
    respond(trimmed)
  }

  return (
    <Dialog open={visible} onOpenChange={(open) => { if (!open) respond(null) }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{options.title || '请输入'}</DialogTitle>
          {options.message && <DialogDescription>{options.message}</DialogDescription>}
        </DialogHeader>
        <Input
          ref={inputRef}
          value={value}
          placeholder={options.placeholder}
          aria-label={options.title || '输入'}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              submit()
            }
          }}
        />
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => respond(null)}>{options.cancelText || '取消'}</Button>
          <Button size="sm" disabled={!value.trim()} onClick={submit}>{options.confirmText || '确定'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
