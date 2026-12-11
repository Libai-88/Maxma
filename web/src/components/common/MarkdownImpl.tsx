import { useEffect, useMemo, useRef } from 'react'
import { renderMarkdown, renderMarkdownRaw, contentNeedsIsolation } from '@/utils/markdown'
import { safeCopyText } from '@/lib/clipboard'
import { useMediaViewer } from '@/components/common/MediaViewer'
import { HtmlSandbox } from '@/components/common/HtmlSandbox'
import { createLogger } from '@/utils/logger'

const log = createLogger('Markdown')

/**
 * Markdown 渲染（markdown-it + KaTeX + task lists）。
 *
 * 两条增强都在 DOM 层完成（消毒器会剥离
 * `<button>`，因此复制按钮不能进 markdown 字符串）：
 *  - 每个代码块包一层 `.md-code`，注入语言标签与「复制」按钮（事件委托）；
 *  - 点击图片打开全屏媒体查看器（同容器内图片可左右切换）。
 *
 * 分发：内容里出现需要隔离的原始 HTML（`<script>` / `<style>` / `<iframe>` /
 * `onXxx=` / `javascript:` 伪协议）时改走 `HtmlSandbox`——消毒版会把这类标签
 * 整个剥掉，用户只看到空白；沙箱版能让它在 iframe 里真的跑起来，且 CSS 不泄漏。
 * 流式期间（`streaming`）一律内联渲染：iframe 会随每个 token 重载。
 */
export function Markdown({
  content,
  className,
  raw = false,
  streaming = false,
}: {
  content: string
  className?: string
  raw?: boolean
  /** 流式接收中：禁用沙箱，避免 iframe 因内容频繁变化而反复重载。 */
  streaming?: boolean
}) {
  const useSandbox = useMemo(() => {
    if (streaming || raw || !content) return false
    try {
      return contentNeedsIsolation(content)
    } catch (e) {
      // 检测本身异常时按「需要隔离」处理：宁可多一层沙箱，不要漏掉脚本。
      log.error('[Markdown] contentNeedsIsolation 检测异常:', e)
      return true
    }
  }, [content, streaming, raw])

  const html = useMemo(() => (raw ? renderMarkdownRaw(content) : renderMarkdown(content)), [content, raw])
  const ref = useRef<HTMLDivElement>(null)
  const openMedia = useMediaViewer((s) => s.open)

  // 每次渲染后装饰代码块（幂等：已包过的跳过）
  useEffect(() => {
    const root = ref.current
    if (!root) return
    root.querySelectorAll('pre').forEach((pre) => {
      if (pre.parentElement?.classList.contains('md-code')) return
      if (!pre.querySelector('code')) return
      const wrap = document.createElement('div')
      wrap.className = 'md-code'
      const codeEl = pre.querySelector('code')
      const langMatch = /language-([\w+-]+)/.exec(codeEl?.className ?? '')
      if (langMatch) {
        const label = document.createElement('span')
        label.className = 'md-code-lang'
        label.textContent = langMatch[1]!
        wrap.append(label)
      }
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'md-code-copy'
      btn.textContent = '复制'
      pre.replaceWith(wrap)
      wrap.append(btn, pre)
    })
  }, [html])

  const onClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement

    // 代码复制（事件委托：流式重渲染后无需重复绑定）
    const copyBtn = target.closest('.md-code-copy') as HTMLElement | null
    if (copyBtn) {
      const code = copyBtn.closest('.md-code')?.querySelector('pre code')
      if (!code) return
      const ok = await safeCopyText(code.textContent ?? '')
      copyBtn.textContent = ok ? '已复制' : '复制失败'
      copyBtn.classList.toggle('is-done', ok)
      copyBtn.classList.toggle('is-failed', !ok)
      setTimeout(() => {
        copyBtn.textContent = '复制'
        copyBtn.classList.remove('is-done', 'is-failed')
      }, 1600)
      return
    }

    // 图片 → 全屏查看（同容器图片可切换）
    if (target.tagName === 'IMG') {
      e.preventDefault()
      const img = target as HTMLImageElement
      const container = img.closest('.markdown-body')
      const all = container ? Array.from(container.querySelectorAll('img')) : [img]
      const items = all.map((im) => ({ src: (im as HTMLImageElement).src, alt: (im as HTMLImageElement).alt }))
      openMedia(items, all.indexOf(img))
    }
  }

  if (useSandbox) {
    // 沙箱分支：复制按钮与图片查看器在 iframe 内不生效（跨文档），
    // 那两条增强只在消毒分支上做——这是 Vue 版就有的取舍。
    return <HtmlSandbox html={html} className={className} />
  }

  return (
    <div
      ref={ref}
      className={['markdown-body', className].filter(Boolean).join(' ')}
      onClick={(e) => void onClick(e)}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}