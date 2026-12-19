/** 识别 ` ```openui ` / ` ```oui ` 围栏；`openui` 是主名，`oui` 是简写容错。 */
const FENCE_RE = /```(?:openui|oui)[ \t]*\r?\n([\s\S]*?)(?:```|$)/g

export interface GenUiSegment {
  kind: 'text' | 'ui'
  content: string
  open?: boolean
}

/**
 * 把正文切成文本段与 UI 段。
 *
 * 未闭合围栏（流式末尾）也会被识别为 UI 段，`open: true` 让调用方决定
 * 是否按流式渲染。
 */
export function splitGenUiSegments(content: string): GenUiSegment[] {
  const segments: GenUiSegment[] = []
  let last = 0
  FENCE_RE.lastIndex = 0
  for (const match of content.matchAll(FENCE_RE)) {
    const index = match.index ?? 0
    if (index > last) segments.push({ kind: 'text', content: content.slice(last, index) })
    const body = match[1] ?? ''
    // match[0] 以 ``` 结尾说明围栏已闭合；否则是流式截断。
    const closed = match[0].trimEnd().endsWith('```') && match[0].length > body.length
    segments.push({ kind: 'ui', content: body.trim(), open: !closed })
    last = index + match[0].length
  }
  if (last < content.length) segments.push({ kind: 'text', content: content.slice(last) })
  return segments
}

/** 正文是否含生成式 UI 围栏；用于决定是否按需加载 Renderer 与库。 */
export function hasGenUiSegment(content: string): boolean {
  if (!content) return false
  return splitGenUiSegments(content).some((segment) => segment.kind === 'ui')
}
