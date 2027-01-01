import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  renderMarkdown,
  renderMarkdownRaw,
  contentNeedsIsolation,
  isMathRendererReady,
  subscribeMathRenderer,
} from '@/utils/markdown'
import { useMediaViewer } from '@/components/common/mediaViewerStore'
import { HtmlSandbox } from '@/components/common/HtmlSandbox'
import { CodeBlock } from '@/components/ui/code-block'
import { createLogger } from '@/utils/logger'

const log = createLogger('Markdown')

/**
 * Markdown 渲染（markdown-it + KaTeX + task lists）。
 *
 * 代码围栏由 markdown-it 输出占位容器，再挂载 React CodeBlock（复制、换行、
 * 行号与高亮）；点击图片打开全屏媒体查看器（同容器内图片可左右切换）。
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
  const [mathReady, setMathReady] = useState(() => isMathRendererReady())
  // katex 按需加载：就绪前含公式的内容按原文显示，就绪后重算一次。
  useEffect(() => {
    if (mathReady) return
    if (isMathRendererReady()) {
      setMathReady(true)
      return
    }
    return subscribeMathRenderer(() => setMathReady(true))
  }, [mathReady])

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

  const html = useMemo(() => {
    // mathReady 变化时重算：公式渲染器就绪前按原文渲染，就绪后替换。
    void mathReady
    return raw ? renderMarkdownRaw(content) : renderMarkdown(content)
  }, [content, raw, mathReady])
  const ref = useRef<HTMLDivElement>(null)
  const openMedia = useMediaViewer((s) => s.open)
  const [codeBlocks, setCodeBlocks] = useState<Array<{
    host: HTMLElement
    code: string
    language: string
    title?: string
  }>>([])

  // 外层的 HTML 每次变化都会替换占位容器；在绘制前读回原始代码并挂载 React 组件。
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) {
      setCodeBlocks((previous) => previous.length ? [] : previous)
      return
    }
    const hosts = Array.from(root.querySelectorAll<HTMLElement>('[data-md-code-block="true"]'))
    const next = hosts.map((host) => {
      const code = host.querySelector('code')?.textContent ?? ''
      const language = host.dataset.language || 'text'
      const title = host.dataset.title || undefined
      host.replaceChildren()
      return { host, code, language, title }
    })
    setCodeBlocks((previous) => next.length || previous.length ? next : previous)
  }, [html, useSandbox])

  const onClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement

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
    <>
      <div
        ref={ref}
        className={['markdown-body', className].filter(Boolean).join(' ')}
        onClick={(e) => void onClick(e)}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {codeBlocks.map((block, index) => createPortal(
        <CodeBlock
          code={block.code}
          language={block.language}
          title={block.title}
          streaming={streaming}
          lineNumbers={block.code.split('\n').length >= 8}
        />,
        block.host,
        index,
      ))}
    </>
  )
}
