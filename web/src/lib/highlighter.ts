import * as React from 'react'
import type {
  HighlighterCore,
  ThemeRegistration,
} from 'shiki/core'

const languages = {
  bash: () => import('shiki/langs/shellscript.mjs'),
  shell: () => import('shiki/langs/shellscript.mjs'),
  powershell: () => import('shiki/langs/powershell.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  less: () => import('shiki/langs/less.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  dockerfile: () => import('shiki/langs/dockerfile.mjs'),
  vue: () => import('shiki/langs/vue.mjs'),
  svelte: () => import('shiki/langs/svelte.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  lua: () => import('shiki/langs/lua.mjs'),
  r: () => import('shiki/langs/r.mjs'),
  dart: () => import('shiki/langs/dart.mjs'),
} as const

type LanguageName = keyof typeof languages

const aliases: Record<string, LanguageName> = {
  sh: 'shell',
  zsh: 'shell',
  shellscript: 'shell',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  py: 'python',
  md: 'markdown',
  yml: 'yaml',
  rb: 'ruby',
  rs: 'rust',
  cs: 'csharp',
  'c++': 'cpp',
  'c#': 'csharp',
  docker: 'dockerfile',
  gql: 'graphql',
  kt: 'kotlin',
}

const MAX_HIGHLIGHT_CHARS = 120_000

/**
 * 高亮颜色映射到应用语义 token，浅色、深色和自定义主题共用一份语法主题。
 * Shiki 会把非 # 开头的颜色保留为 CSS 变量，因此主题切换不需要重新分词。
 */
const maxmaTheme: ThemeRegistration = {
  name: 'maxma',
  type: 'dark',
  colors: {
    'editor.background': 'transparent',
    'editor.foreground': 'var(--foreground)',
  },
  settings: [
    {
      settings: {
        foreground: 'var(--foreground)',
        background: 'transparent',
      },
    },
    {
      scope: ['comment', 'punctuation.definition.comment', 'string.comment'],
      settings: { foreground: 'var(--muted-foreground)', fontStyle: 'italic' },
    },
    {
      scope: [
        'keyword',
        'keyword.control',
        'keyword.operator.new',
        'storage',
        'storage.type',
        'storage.modifier',
        'entity.name.tag',
      ],
      settings: { foreground: 'var(--syn-keyword)' },
    },
    {
      scope: [
        'string',
        'string.quoted',
        'string.template',
        'constant.other.symbol',
        'markup.inline.raw',
      ],
      settings: { foreground: 'var(--syn-string)' },
    },
    {
      scope: [
        'constant.numeric',
        'constant.language',
        'constant.character',
        'support.constant',
        'variable.other.constant',
      ],
      settings: { foreground: 'var(--syn-number)' },
    },
    {
      scope: [
        'entity.name.function',
        'support.function',
        'variable.function',
        'meta.function-call',
        'entity.other.attribute-name',
      ],
      settings: { foreground: 'var(--syn-name)' },
    },
    {
      scope: [
        'entity.name.type',
        'entity.name.class',
        'support.type',
        'support.class',
        'entity.other.inherited-class',
      ],
      settings: { foreground: 'var(--link)' },
    },
    {
      scope: ['variable', 'variable.other', 'meta.definition.variable', 'punctuation'],
      settings: { foreground: 'var(--foreground)' },
    },
    {
      scope: ['invalid', 'invalid.illegal'],
      settings: { foreground: 'var(--destructive)' },
    },
  ],
}

export interface HighlightToken {
  content: string
  style?: React.CSSProperties
}

interface HighlightTokenSource {
  color?: string
  fontStyle?: number
  htmlStyle?: Record<string, string>
}

/** Shiki 4 exposes token colors on `color`/`fontStyle`; style tokens with CSS variables. */
export function highlightTokenStyle(token: HighlightTokenSource): React.CSSProperties | undefined {
  if (token.htmlStyle) return token.htmlStyle as React.CSSProperties
  const style: React.CSSProperties = {}
  if (token.color) style.color = token.color
  if (token.fontStyle) {
    if (token.fontStyle & 1) style.fontStyle = 'italic'
    if (token.fontStyle & 2) style.fontWeight = 600
    const decorations = [
      token.fontStyle & 4 ? 'underline' : '',
      token.fontStyle & 8 ? 'line-through' : '',
    ].filter(Boolean)
    if (decorations.length > 0) style.textDecoration = decorations.join(' ')
  }
  return Object.keys(style).length > 0 ? style : undefined
}

export type HighlightedLines = HighlightToken[][]

export interface LoadedHighlighter {
  language: string
  highlightLines: (code: string) => HighlightedLines
}

let highlighterPromise: Promise<HighlighterCore> | undefined
const languagePromises = new Map<string, Promise<LoadedHighlighter | null>>()

function getHighlighter() {
  highlighterPromise ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] = await Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
    ])
    return createHighlighterCore({
      themes: [maxmaTheme],
      langs: [],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    })
  })()
  return highlighterPromise
}

export function normalizeLanguage(language: string): LanguageName | null {
  const key = language.trim().toLowerCase()
  if (!key || key === 'text' || key === 'plaintext' || key === 'ansi') return null
  if (key in languages) return key as LanguageName
  return aliases[key] ?? null
}

export function loadHighlighter(language: string): Promise<LoadedHighlighter | null> {
  const lang = normalizeLanguage(language)
  if (!lang) return Promise.resolve(null)
  const cached = languagePromises.get(lang)
  if (cached) return cached

  const pending = (async () => {
    const shiki = await getHighlighter()
    if (!shiki.getLoadedLanguages().includes(lang)) {
      await shiki.loadLanguage(languages[lang])
    }
    return {
      language: lang,
      highlightLines(code: string): HighlightedLines {
        if (code.length > MAX_HIGHLIGHT_CHARS) return []
        const result = shiki.codeToTokens(code, { lang, theme: 'maxma' })
        return result.tokens.map((line) =>
          line.map((token) => ({
            content: token.content,
            style: highlightTokenStyle(token),
          })),
        )
      },
    } satisfies LoadedHighlighter
  })().catch(() => null)

  languagePromises.set(lang, pending)
  return pending
}

/**
 * 按需加载语言并返回逐行 token。流式期间由调用方禁用，避免每个 token 都重分词；
 * 高亮尚未就绪或语言不在名单内时返回 null，由组件使用纯文本降级。
 */
export function useHighlightedCode(
  code: string,
  language: string,
  enabled = true,
): HighlightedLines | null {
  const lang = normalizeLanguage(language)
  const [loaded, setLoaded] = React.useState<LoadedHighlighter | null>(null)

  React.useEffect(() => {
    if (!enabled || !lang) {
      setLoaded(null)
      return
    }
    let cancelled = false
    void loadHighlighter(lang).then((next) => {
      if (!cancelled) setLoaded(next)
    })
    return () => {
      cancelled = true
    }
  }, [enabled, lang])

  return React.useMemo(() => {
    if (!enabled || !lang || !loaded || loaded.language !== lang) return null
    try {
      const lines = loaded.highlightLines(code)
      return lines.length > 0 ? lines : null
    } catch {
      return null
    }
  }, [code, enabled, lang, loaded])
}
