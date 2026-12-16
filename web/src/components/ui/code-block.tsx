import * as React from 'react'
import { Check, Copy, ListOrdered, WrapText } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { useHighlightedCode } from '@/lib/highlighter'
import {
  languageLabel,
  parseAnsiLine,
  prepareCode,
  type AnsiSpan,
  type CodeRow,
} from '@/lib/codeBlockModel'
import { safeCopyText } from '@/lib/clipboard'
import { cn } from '@/lib/utils'

const ANSI_TONE_CLASS: Record<NonNullable<AnsiSpan['tone']>, string> = {
  muted: 'text-muted-foreground',
  destructive: 'text-destructive',
  success: 'text-success',
  warn: 'text-[var(--status-warn)]',
  link: 'text-link',
  accent: 'text-[var(--clash,var(--primary))]',
  name: 'text-[var(--syn-name)]',
}

function renderAnsiLine(line: string): React.ReactNode {
  return parseAnsiLine(line).map((span, index) => (
    <span
      key={index}
      className={cn(
        span.tone && ANSI_TONE_CLASS[span.tone],
        span.bold && 'font-semibold',
        span.dim && 'opacity-60',
        span.italic && 'italic',
        span.underline && 'underline underline-offset-2',
      )}
    >
      {span.text}
    </span>
  ))
}

function renderPlainRow(row: CodeRow, ansi: boolean): React.ReactNode {
  if (ansi) return renderAnsiLine(row.text)
  return row.text || '\u200b'
}

export interface CodeBlockProps {
  code: string
  language?: string
  title?: string
  streaming?: boolean
  size?: 'default' | 'sm'
  tone?: 'default' | 'destructive'
  wrap?: boolean
  lineNumbers?: boolean
  maxHeightClass?: string
  className?: string
}

/**
 * 代码、命令输出、diff 与终端文本的统一展示面。
 *
 * 行号与 diff 标记由伪元素绘制，复制按钮使用 prepareCode 的纯文本结果，
 * 所以复制内容和手工选择都不会混入展示层符号。
 */
export function CodeBlock({
  code,
  language = 'text',
  title,
  streaming = false,
  size = 'default',
  tone = 'default',
  wrap: initialWrap = false,
  lineNumbers: initialLineNumbers = false,
  maxHeightClass,
  className,
}: CodeBlockProps) {
  const [wrap, setWrap] = React.useState(initialWrap)
  const [lineNumbers, setLineNumbers] = React.useState(initialLineNumbers)
  const [copied, setCopied] = React.useState(false)
  const prepared = React.useMemo(() => prepareCode(code, language), [code, language])
  const highlightSource = React.useMemo(
    () => (prepared.diff || prepared.ansi ? '' : prepared.rows.map((row) => row.text).join('\n')),
    [prepared],
  )
  const highlighted = useHighlightedCode(
    highlightSource,
    language,
    !streaming && !prepared.diff && !prepared.ansi,
  )
  const label = title?.trim() || languageLabel(language)
  const langBadge = title?.trim() ? languageLabel(language) : ''

  React.useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    if (streaming) return
    const ok = await safeCopyText(prepared.copyText)
    if (ok) setCopied(true)
  }

  return (
    <div
      data-slot="code-block"
      data-size={size}
      data-tone={tone}
      data-wrap={wrap || undefined}
      data-numbered={lineNumbers || undefined}
      className={cn(
        'group/code-block relative flex w-full min-w-0 flex-col overflow-hidden rounded-xl border border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] text-foreground',
        tone === 'destructive' && 'border-destructive/25 bg-destructive/5 text-destructive',
        className,
      )}
    >
      <div
        data-slot="code-block-header"
        className={cn(
          'flex min-h-9 shrink-0 items-center gap-2 border-b border-[var(--nd-rule)] px-3 py-1.5 text-caption text-muted-foreground',
          tone === 'destructive' && 'border-destructive/20 text-destructive',
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span data-slot="code-block-title" className="min-w-0 truncate font-medium text-foreground">
            {label}
          </span>
          {langBadge && (
            <span className="shrink-0 rounded-md border border-[var(--nd-rule)] px-2.5 py-1.5 font-mono text-micro text-muted-foreground">
              {langBadge}
            </span>
          )}
        </div>
        <div data-slot="code-block-actions" className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={wrap ? '关闭自动换行' : '自动换行'}
            aria-pressed={wrap}
            title={wrap ? '关闭自动换行' : '自动换行'}
            onClick={() => setWrap((value) => !value)}
            className="text-muted-foreground hover:text-foreground"
          >
            <WrapText />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={lineNumbers ? '隐藏行号' : '显示行号'}
            aria-pressed={lineNumbers}
            title={lineNumbers ? '隐藏行号' : '显示行号'}
            onClick={() => setLineNumbers((value) => !value)}
            className="text-muted-foreground hover:text-foreground"
          >
            <ListOrdered />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={copied ? '已复制代码' : '复制代码'}
            title={streaming ? '代码尚未输出完整' : copied ? '已复制' : '复制代码'}
            disabled={streaming}
            onClick={() => void copy()}
            className="text-muted-foreground hover:text-foreground"
          >
            {copied ? <Check className="text-success" /> : <Copy />}
          </Button>
          <span aria-live="polite" className="sr-only">
            {copied ? '已复制' : ''}
          </span>
        </div>
      </div>

      <pre
        data-slot="code-block-content"
        dir="ltr"
        tabIndex={0}
        style={{ counterReset: 'code-line 0' }}
        className={cn(
          'scrollbar-thin min-h-0 min-w-0 overflow-auto px-3 py-2.5 font-mono text-meta leading-[1.6] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/45',
          size === 'sm' && 'px-3 py-2 text-micro',
          maxHeightClass,
          wrap && 'whitespace-pre-wrap [overflow-wrap:anywhere]',
          tone === 'destructive' && 'text-destructive',
        )}
      >
        <code data-slot="code-block-code" className="block min-w-max">
          {prepared.rows.map((row, index) => {
            const highlightedLine = highlighted?.[index]
            return (
              <span
                key={index}
                data-slot="code-block-line"
                data-variant={row.variant}
                className="code-block-line"
              >
                <span data-slot="code-block-line-content" className="code-block-line-content">
                  {highlightedLine && highlightedLine.length > 0
                    ? highlightedLine.map((token, tokenIndex) => (
                        <span key={tokenIndex} style={token.style}>
                          {token.content}
                        </span>
                      ))
                    : renderPlainRow(row, prepared.ansi)}
                </span>
              </span>
            )
          })}
        </code>
      </pre>
    </div>
  )
}
