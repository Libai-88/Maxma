/**
 * useCanvasShortcuts — 画布的全局键盘路径。
 *
 * 从 DesignCanvasPane 抽出。这一块单独成文件的理由不是行数：Esc 的「关掉最上面那一层」
 * 有五级优先级（预设菜单 → 模板菜单 → 卡片抽屉 → 侧栏 → 清空选区），把它和画布状态
 * 放在一起改，最容易出现「新加一层浮层却忘了排进 Esc 顺序」的静默 bug。
 *
 * 修饰键与单键分两段处理：带 Cmd/Ctrl 的组合在输入框里也该生效（撤销），
 * 单键（Delete / 空格 / 工具字母）必须先排除可编辑目标。
 */
import { useEffect } from 'react'

import type { CanvasTool, DesignElement, DesignProject } from '@/types/designCanvas'
import { isEditableTarget } from './designCanvasHelpers'

export interface CanvasShortcutDeps {
  enabled: boolean
  project: DesignProject | null
  selectedElements: readonly DesignElement[]
  /** 画布控制器里被快捷键用到的那些动作。 */
  undo: () => void
  redo: () => void
  groupSelection: () => void
  ungroupSelection: () => void
  duplicateSelection: () => void
  removeSelected: () => void
  selectMany: (ids: readonly string[]) => void
  selectNone: () => void
  /** 浮层开合：Esc 按这个顺序从外到内关。 */
  presetOpen: boolean
  setPresetOpen: (open: boolean) => void
  templateOpen: boolean
  setTemplateOpen: (open: boolean) => void
  drawerOpen: boolean
  setDrawerOpen: (open: boolean) => void
  panelOpen: boolean
  closePanel: () => void
  /** 工具切换（字母键）；image 由调用方接管（打开文件选择框）。 */
  setTool: (tool: CanvasTool) => void
  onImageToolShortcut: () => void
  tools: readonly { id: CanvasTool; key: string }[]
}

export function useCanvasShortcuts(deps: CanvasShortcutDeps): void {
  const {
    enabled, project, selectedElements,
    undo, redo, groupSelection, ungroupSelection, duplicateSelection, removeSelected, selectMany, selectNone,
    presetOpen, setPresetOpen, templateOpen, setTemplateOpen,
    drawerOpen, setDrawerOpen, panelOpen, closePanel,
    setTool, onImageToolShortcut, tools,
  } = deps

  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      // 可编辑目标只拦「单键」快捷键（Delete/空格/工具字母）：在输入框里按
      // Ctrl+A 应该是选文本，但如果在这里一刀切 return，画布自己的组合键
      // （撤销/成组/复制/全选）也会跟着失效——实测就是这么坏的。
      const inEditable = isEditableTarget(event.target)
      const key = event.key.toLowerCase()
      const mod = event.metaKey || event.ctrlKey

      if (mod && key === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (mod && key === 'g') {
        event.preventDefault()
        if (event.shiftKey) ungroupSelection()
        else groupSelection()
        return
      }
      if (mod && key === 'd') {
        event.preventDefault()
        duplicateSelection()
        return
      }
      if (mod && key === 'a') {
        event.preventDefault()
        selectMany(project?.elements.map((element) => element.id) ?? [])
        return
      }
      if (event.key === 'Escape') {
        // 由外到内：先关最上面那一层浮层，最后才清空选区。
        if (presetOpen) setPresetOpen(false)
        else if (templateOpen) setTemplateOpen(false)
        else if (drawerOpen) setDrawerOpen(false)
        else if (panelOpen) closePanel()
        else selectNone()
        return
      }
      if (mod || event.altKey) return

      if (inEditable) return
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedElements.length === 0) return
        event.preventDefault()
        removeSelected()
        return
      }
      if (event.key === ' ') {
        event.preventDefault()
        setTool('pan')
        return
      }
      const entry = tools.find((item) => item.key.toLowerCase() === key)
      if (!entry) return
      event.preventDefault()
      if (entry.id === 'image') onImageToolShortcut()
      else setTool(entry.id)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    enabled, project, selectedElements,
    undo, redo, groupSelection, ungroupSelection, duplicateSelection, removeSelected, selectMany, selectNone,
    presetOpen, setPresetOpen, templateOpen, setTemplateOpen,
    drawerOpen, setDrawerOpen, panelOpen, closePanel,
    setTool, onImageToolShortcut, tools,
  ])
}
