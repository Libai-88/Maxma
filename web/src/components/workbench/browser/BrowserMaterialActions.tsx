import { Camera, LibraryBig } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { useSaveSessionMaterial } from '@/hooks/useSaveSessionMaterial'
import type { BrowserNetworkPolicy, BrowserState, MaxmaBrowserBridge, BrowserPageCapture, BrowserPageIdentity } from '@/types/desktop'

export function BrowserNetworkPolicyPanel({
  state,
  mode,
  domains,
  onModeChange,
  onDomainsChange,
  onSave,
  onCancel,
}: {
  state: BrowserState | null
  mode: BrowserNetworkPolicy['mode']
  domains: string
  onModeChange: (mode: BrowserNetworkPolicy['mode']) => void
  onDomainsChange: (domains: string) => void
  onSave: () => void
  onCancel: () => void
}) {
  return (
    <div className="h-full overflow-y-auto p-3" aria-label="网络 allowlist 设置">
      <p className="text-sm font-medium">网络 allowlist</p>
      <p className="mt-1 text-xs text-muted-foreground">默认允许 http/https。切换后只允许列表中的主机及其子域；页面主请求和图片/脚本等子资源都会被拦截。</p>
      <label className="mt-3 block text-caption font-medium" htmlFor="browser-network-mode">网络模式</label>
      <select
        id="browser-network-mode"
        aria-label="网络访问模式"
        className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
        value={mode}
        onChange={(event) => onModeChange(event.target.value as BrowserNetworkPolicy['mode'])}
      >
        <option value="all">全部 http/https</option>
        <option value="allowlist">仅 allowlist</option>
      </select>
      <label className="mt-3 block text-caption font-medium" htmlFor="browser-network-domains">允许的域名</label>
      <textarea
        id="browser-network-domains"
        aria-label="允许的域名"
        className="mt-1 min-h-24 w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        placeholder="example.com&#10;docs.example.com"
        disabled={mode === 'all'}
        value={domains}
        onChange={(event) => onDomainsChange(event.target.value)}
      />
      <p className="mt-1 text-caption text-muted-foreground">每行一个或用逗号分隔；写 example.com 会同时允许其子域。最多 200 个。</p>
      {(state?.network.blocked.length ?? 0) > 0 && (
        <p className="mt-2 text-caption text-destructive">已拦截 {state?.network.blocked.length} 个请求，最近：{state?.network.blocked[0]?.host}</p>
      )}
      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={onSave}>保存策略</Button>
        <Button size="sm" variant="ghost" aria-label="取消网络设置" onClick={onCancel}>取消</Button>
      </div>
    </div>
  )
}

type BrowserMaterialActionsProps = {
  bridge?: MaxmaBrowserBridge
  state: BrowserState | null
  sessionId: string | null
  ready: boolean
  onNotice: (notice: string) => void
  onError: (error: string) => void
}

export function BrowserMaterialActions({
  bridge,
  state,
  sessionId,
  ready,
  onNotice,
  onError,
}: BrowserMaterialActionsProps) {
  const { saving, save } = useSaveSessionMaterial(sessionId ?? undefined)
  const tabs = state?.tabs ?? []

  function currentPageIdentity(): BrowserPageIdentity | null {
    if (!state?.visible || !state.activeTabId) return null
    const tab = tabs.find((item) => item.id === state.activeTabId && item.active)
    const url = tab?.url || state.url
    if (!tab || !url || url === 'about:blank') return null
    return { tabId: tab.id, url }
  }

  async function saveSelection() {
    const readSelection = bridge?.readSelection
    if (!bridge || !readSelection || saving) return
    if (!sessionId) {
      onNotice('请先打开一个会话')
      return
    }
    const expected = currentPageIdentity()
    if (!expected) {
      onNotice('当前没有可保存的网页')
      return
    }
    if (!ready) return
    try {
      const material = await save(async () => {
        const selection = await readSelection(expected)
        const text = selection.text.trim()
        if (!text) throw new Error('请先在网页中选中文字')
        if (selection.tabId !== expected.tabId || selection.url !== expected.url) {
          throw new Error('网页已变化，请重新选择后再保存')
        }
        return {
          kind: 'text' as const,
          title: selection.title.trim() || '网页选中文字',
          source: selection.url,
          content: text,
        }
      })
      if (material) {
        onError('')
        onNotice('网页选中文字已存到本会话资料')
      }
    } catch (reason) {
      onNotice('')
      onError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  async function saveScreenshot() {
    const readSelection = bridge?.readSelection
    const capturePage = bridge?.capture
    if (!bridge || !readSelection || !capturePage || saving) return
    if (!sessionId) {
      onNotice('请先打开一个会话')
      return
    }
    const expected = currentPageIdentity()
    if (!expected) {
      onNotice('当前没有可保存的网页')
      return
    }
    if (!ready) return
    try {
      const material = await save(async () => {
        const capture: BrowserPageCapture = await capturePage(expected)
        if (capture.tabId !== expected.tabId || capture.url !== expected.url) {
          throw new Error('网页已变化，请重新截图后再保存')
        }
        if (!capture.dataUrl) throw new Error('网页截图为空，请稍后重试')
        return {
          kind: 'image' as const,
          title: capture.title.trim() || '网页截图',
          source: capture.url,
          content: capture.dataUrl,
        }
      })
      if (material) {
        onError('')
        onNotice('网页截图已存到本会话资料')
      }
    } catch (reason) {
      onNotice('')
      onError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const unsupported = !bridge?.readSelection
  const unavailable = unsupported || !ready || !sessionId || saving || !currentPageIdentity()

  return (
    <>
      <Button
        size="icon"
        variant="ghost"
        className="h-7 w-7"
        aria-label="将网页选中文字存到本会话"
        title="存到本会话资料（AI 可读、带来源）"
        disabled={unavailable}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => void saveSelection()}
      >
        <LibraryBig className="h-3.5 w-3.5" />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        className="h-7 w-7"
        aria-label="将网页截图存到本会话"
        title="存到本会话资料（AI 可读、带来源）"
        disabled={unavailable}
        onClick={() => void saveScreenshot()}
      >
        <Camera className="h-3.5 w-3.5" />
      </Button>
    </>
  )
}
