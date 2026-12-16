export type CodeLineVariant = 'default' | 'added' | 'removed' | 'highlighted'

export interface CodeRow {
  text: string
  variant: CodeLineVariant
}

export interface PreparedCode {
  rows: CodeRow[]
  copyText: string
  diff: boolean
  ansi: boolean
}

export interface AnsiSpan {
  text: string
  tone?: 'muted' | 'destructive' | 'success' | 'warn' | 'link' | 'accent' | 'name'
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
}

const ESC = String.fromCharCode(27)
const ANSI_ESCAPE_PATTERN = `${ESC}\\[[0-?]*[ -/]*[@-~]`
const ANSI_ESCAPE_RE = new RegExp(ANSI_ESCAPE_PATTERN, 'g')
const ANSI_TEST_RE = new RegExp(ANSI_ESCAPE_PATTERN)

export function hasAnsi(text: string): boolean {
  return ANSI_TEST_RE.test(text)
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, '')
}

function normalizeRows(code: string): string[] {
  const normalized = code.endsWith('\n') ? code.slice(0, -1) : code
  return normalized.split('\n')
}

function isDiffHeader(line: string): boolean {
  return /^(---|\+\+\+) /.test(line)
}

/**
 * 把统一 diff 转成可展示的代码行。+/- 标记由 CSS 绘制，因此复制按钮和
 * 手工选择都不会把行号、diff 前缀一起带走。
 */
export function prepareCode(code: string, language: string): PreparedCode {
  const lang = language.trim().toLowerCase()
  const ansi = lang === 'ansi' || hasAnsi(code)
  if (ansi) {
    const plain = stripAnsi(code)
    return {
      rows: normalizeRows(plain).map((text) => ({ text, variant: 'default' })),
      copyText: plain,
      diff: false,
      ansi: true,
    }
  }

  const diff = lang === 'diff' || lang === 'patch'
  if (!diff) {
    return {
      rows: normalizeRows(code).map((text) => ({ text, variant: 'default' })),
      copyText: code,
      diff: false,
      ansi: false,
    }
  }

  const copyLines: string[] = []
  const rows = normalizeRows(code).map((line) => {
    if (isDiffHeader(line)) {
      copyLines.push(line)
      return { text: line, variant: 'default' as const }
    }
    if (line.startsWith('@@')) {
      copyLines.push(line)
      return { text: line, variant: 'highlighted' as const }
    }
    if (line.startsWith('+')) {
      const text = line.slice(1)
      copyLines.push(text)
      return { text, variant: 'added' as const }
    }
    if (line.startsWith('-')) {
      const text = line.slice(1)
      copyLines.push(text)
      return { text, variant: 'removed' as const }
    }
    if (line.startsWith(' ')) {
      const text = line.slice(1)
      copyLines.push(text)
      return { text, variant: 'default' as const }
    }
    copyLines.push(line)
    return { text: line, variant: 'default' as const }
  })

  return { rows, copyText: copyLines.join('\n'), diff: true, ansi: false }
}

const ANSI_COLOR_TONES: Record<number, AnsiSpan['tone']> = {
  30: 'muted',
  31: 'destructive',
  32: 'success',
  33: 'warn',
  34: 'link',
  35: 'accent',
  36: 'name',
  37: 'muted',
  90: 'muted',
  91: 'destructive',
  92: 'success',
  93: 'warn',
  94: 'link',
  95: 'accent',
  96: 'name',
  97: 'muted',
}

/** 解析常用 SGR 颜色与字重；未知控制码直接忽略，避免终端输出出现裸转义串。 */
export function parseAnsiLine(line: string): AnsiSpan[] {
  const spans: AnsiSpan[] = []
  let state: Omit<AnsiSpan, 'text'> = {}
  let cursor = 0
  let match: RegExpExecArray | null
  const pattern = new RegExp(`${ESC}\\[([0-9;]*)m`, 'g')

  const push = (text: string) => {
    if (!text) return
    spans.push({ ...state, text })
  }

  while ((match = pattern.exec(line)) !== null) {
    push(line.slice(cursor, match.index))
    cursor = pattern.lastIndex
    const codes = (match[1] || '0').split(';').map((value) => Number(value || '0'))
    for (const code of codes) {
      if (code === 0) state = {}
      else if (code === 1) state.bold = true
      else if (code === 2) state.dim = true
      else if (code === 3) state.italic = true
      else if (code === 4) state.underline = true
      else if (code === 22) {
        state.bold = false
        state.dim = false
      } else if (code === 23) state.italic = false
      else if (code === 24) state.underline = false
      else if (code === 39) state.tone = undefined
      else if (code in ANSI_COLOR_TONES) state.tone = ANSI_COLOR_TONES[code]
    }
  }
  push(line.slice(cursor))
  if (spans.length === 0) spans.push({ text: '' })
  return spans
}

const LANGUAGE_LABELS: Record<string, string> = {
  bash: 'Bash',
  sh: 'Shell',
  shell: 'Shell',
  zsh: 'Zsh',
  powershell: 'PowerShell',
  js: 'JavaScript',
  javascript: 'JavaScript',
  jsx: 'JSX',
  ts: 'TypeScript',
  typescript: 'TypeScript',
  tsx: 'TSX',
  json: 'JSON',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  html: 'HTML',
  xml: 'XML',
  md: 'Markdown',
  markdown: 'Markdown',
  py: 'Python',
  python: 'Python',
  sql: 'SQL',
  yml: 'YAML',
  yaml: 'YAML',
  diff: 'Diff',
  patch: 'Diff',
  ansi: 'Terminal',
  text: 'Text',
  plaintext: 'Text',
}

export function languageLabel(language: string): string {
  const key = language.trim().toLowerCase()
  return LANGUAGE_LABELS[key] ?? (key ? key.toUpperCase() : 'Text')
}

export function inferCodeLanguage(code: string, hint?: string): string {
  if (hint?.trim()) return hint.trim().toLowerCase()
  if (hasAnsi(code)) return 'ansi'
  const trimmed = code.trim()
  if (!trimmed) return 'text'
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      JSON.parse(trimmed)
      return 'json'
    } catch {
      /* not JSON */
    }
  }
  if (/^@@ -\d|^diff --git /m.test(trimmed)) return 'diff'
  return 'text'
}
