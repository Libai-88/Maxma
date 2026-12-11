/**
 * Markdown.tsx — 门面组件。
 *
 * 实现（markdown-it + KaTeX，约 623K 的 markdown-vendor chunk）按需加载：
 * 首屏只加载对话/文件面板需要的代码，不再被 index.html 的 modulepreload 强制预载。
 * 导入路径不变，调用方零改动。
 */
import { Suspense, lazy } from 'react'

const MarkdownImpl = lazy(() => import('./MarkdownImpl').then((m) => ({ default: m.Markdown })))

export interface MarkdownProps {
  content: string
  className?: string
  /** 原始内容直出（不做消毒/沙箱路径）。 */
  raw?: boolean
  /** 流式接收中：禁用沙箱，避免 iframe 因内容频繁变化而反复重载。 */
  streaming?: boolean
}

export function Markdown({ content, className, raw = false, streaming = false }: MarkdownProps) {
  return (
    <Suspense
      fallback={
        <div className={className} style={{ whiteSpace: 'pre-wrap' }}>
          {content}
        </div>
      }
    >
      <MarkdownImpl content={content} className={className} raw={raw} streaming={streaming} />
    </Suspense>
  )
}
