import MarkdownIt from 'markdown-it'
import taskLists from 'markdown-it-task-lists'

// ── 贴纸路径重写（STICKER-RENDER-001）────────────────────────
// get_sticker 工具返回相对 config/stickers 的路径（如「日常/xxx.webp」），
// 模型会把它原样写进 markdown 图片。前端必须重写为
// /api/stickers/:category/:filename —— 后端对该路由放行鉴权
// （middleware/auth.ts），专为 <img> 这类无自定义头的请求设计。
// 真机踩过：不重写则浏览器按页面 URL 解析 → 404 破图；
// 贴纸是最后一轮唯一内容时，看起来就像「模型不回复」。
// 模型可能写出的前缀形式：`日常/x.webp`、`./日常/x.webp`、
// `stickers/日常/x.webp`、`config/stickers/日常/x.webp`。统一剥掉前缀再匹配。
// 不处理以 `/` 开头的绝对路径：那是站内资源（如 `/uploads/a.webp`），
// 不能当成贴纸改写。匹配规则与后端 stickers.ts 的 CATEGORY_RE / FILENAME_RE 对齐。
const STICKER_SRC_RE = /^(?:\.\/)?(?:config\/)?(?:stickers\/)?((?:[\w\u4e00-\u9fff-]+\/)+[\w-]+\.(?:webp|png|jpe?g|gif))$/i

/** 贴纸相对路径 → 后端 API URL；非贴纸形状的 src 原样返回。 */
export function resolveStickerSrc(src: string): string {
  // markdown-it 的 normalizeLink 会把中文目录编码成 %XX——先解码再匹配
  let decoded = src
  try {
    decoded = decodeURI(src)
  } catch {
    /* 畸形 % 序列：按原文匹配 */
  }
  const match = STICKER_SRC_RE.exec(decoded)
  if (!match) return src
  const rel = match[1]!
  return rel.split('/').length >= 3
    ? `/api/stickers/file/${rel}`
    : `/api/stickers/${rel}`
}

/**
 * `<sticker:category/file.webp>` 标记 → 内联 `<img>`。
 *
 * 两种来源都会写出这个标记：用户在输入框插入贴纸（前端生成），以及模型
 * 回显用户消息里的贴纸标记。此前只有用户气泡解析它，assistant 回答里就
 * 露出裸标签（表现为「表情功能失效」）。这里在 markdown 渲染前统一展开。
 *
 * 代码块与行内代码里的同名文本**不展开**（那是被讨论的代码，不是贴纸）。
 */
const STICKER_TAG_RE = /<sticker:([^<>\s]+)>/g
const PROTECTED_CODE_RE = /(```[\s\S]*?```|`[^`\n]*`)/g

export function expandStickerTags(input: string): string {
  if (!input || !input.includes('<sticker:')) return input
  return input
    .split(PROTECTED_CODE_RE)
    .map((seg, i) => {
      // split 带捕获组：奇数下标是受保护的代码片段，原样保留
      if (i % 2 === 1) return seg
      return seg.replace(STICKER_TAG_RE, (_m, path: string) => {
        const img = path.split('/').length >= 3
          ? `/api/stickers/file/${path}`
          : `/api/stickers/${path}`
        return `<span class="md-sticker"><img src="${img}" alt="贴纸" loading="lazy" decoding="async"></span>`
      })
    })
    .join('')
}

// markdown-it 的 image token 渲染（贴纸路径重写）在 createRenderer 中挂载。

// ── XSS 防御：无外部依赖的轻量级 HTML 消毒 ─────────────────
// 因运行环境限制无法新增 npm 包，使用浏览器原生 DOMParser 实现。

/** 危险标签：这些标签会执行代码或引入外部资源。 */
const DANGEROUS_TAGS = new Set([
  'script', 'style', 'iframe', 'frame', 'object', 'embed', 'applet',
  'meta', 'link', 'base', 'form', 'input', 'textarea', 'select', 'option',
  'noscript', 'template',
])

/** 允许保留但需清理属性的标签。 */
const ALLOWED_TAGS = new Set([
  'div', 'span', 'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'a', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ins',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'blockquote', 'q', 'cite',
  'pre', 'code',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'img', 'figure', 'figcaption',
  'details', 'summary',
  'mark', 'small', 'sub', 'sup', 'time',
  'section', 'article', 'aside', 'header', 'footer', 'main', 'nav',
])

/** URL 属性：需要校验协议，防止 javascript: 伪协议。 */
const URL_ATTRS = new Set([
  'href', 'src', 'srcset', 'action', 'formaction', 'cite', 'poster', 'data',
])

const ALLOWED_URL_SCHEMES = new Set([
  'http:', 'https:', 'mailto:', 'tel:', 'data:', 'ftp:', 'ftps:',
])

/** Known-safe data: URI MIME types (image/* only — other types may contain
 *  executable content or render HTML/JS in the browser). */
const SAFE_DATA_MIME_TYPES = /^data:image\/(png|jpeg|jpg|gif|webp|bmp|avif);/i

function isDangerousUrl(value: string): boolean {
  const trimmed = value.trim().toLowerCase()
  // 拦截 javascript:、vbscript: 等已知危险伪协议
  if (/^(javascript|vbscript)/i.test(trimmed)) {
    return true
  }
  // data: URI 严格白名单：仅允许 image/*（png/jpeg/gif/webp/bmp/avif）
  if (/^data:/i.test(trimmed)) {
    return !SAFE_DATA_MIME_TYPES.test(trimmed)
  }
  // 显式协议但不在白名单内
  const match = trimmed.match(/^([a-z][a-z0-9+.-]*:)/i)
  if (match && !ALLOWED_URL_SCHEMES.has(match[1].toLowerCase())) {
    return true
  }
  return false
}

function sanitizeAttribute(name: string, value: string): string | null {
  const lowerName = name.toLowerCase()

  // 1. 事件处理器全部移除
  if (lowerName.startsWith('on')) {
    return null
  }

  // 2. 危险属性直接移除
  if (
    lowerName === 'style' ||
    lowerName === 'contenteditable' ||
    lowerName === 'draggable' ||
    lowerName === 'form' ||
    lowerName === 'formaction' ||
    lowerName === 'manifest'
  ) {
    return null
  }

  // 3. URL 属性校验协议
  if (URL_ATTRS.has(lowerName) && isDangerousUrl(value)) {
    return null
  }

  return value
}

function sanitizeNode(node: Node): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.cloneNode(false)
  }

  if (node.nodeType === Node.COMMENT_NODE) {
    return null // 移除注释，防止条件注释等技巧
  }

  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null
  }

  const el = node as Element
  const tag = el.tagName.toLowerCase()

  // 移除危险标签（包括子树）
  if (DANGEROUS_TAGS.has(tag)) {
    return null
  }

  // 不在白名单的标签：只保留子节点内容（unwrap）
  if (!ALLOWED_TAGS.has(tag)) {
    const fragment = document.createDocumentFragment()
    el.childNodes.forEach((child) => {
      const sanitized = sanitizeNode(child)
      if (sanitized) fragment.appendChild(sanitized)
    })
    return fragment
  }

  // 创建同类型元素（避免克隆可能存在的污染）
  const safe = document.createElement(tag)
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i]
    if (!attr) continue
    let cleanValue = sanitizeAttribute(attr.name, attr.value)
    if (cleanValue !== null) {
      // STICKER-RENDER-001：原始 HTML 的 <img src="日常/xxx.webp"> 同样重写
      // （模型可能输出 HTML 形式而非 markdown 形式的贴纸图片）
      if (tag === 'img' && attr.name.toLowerCase() === 'src') {
        cleanValue = resolveStickerSrc(cleanValue)
      }
      safe.setAttribute(attr.name, cleanValue)
    }
  }

  el.childNodes.forEach((child) => {
    const sanitized = sanitizeNode(child)
    if (sanitized) safe.appendChild(sanitized)
  })

  return safe
}

/** 对 HTML 字符串进行消毒，移除危险标签、事件处理器与伪协议 URL。 */
export function sanitizeHtml(input: string): string {
  if (!input) return ''
  const parser = new DOMParser()
  const doc = parser.parseFromString(input, 'text/html')
  const fragment = document.createDocumentFragment()

  Array.from(doc.body.childNodes).forEach((child) => {
    const sanitized = sanitizeNode(child)
    if (sanitized) fragment.appendChild(sanitized)
  })

  const wrapper = document.createElement('div')
  wrapper.appendChild(fragment)
  return wrapper.innerHTML
}

// ── 渲染器 ────────────────────────────────────────────────
// 无公式渲染器常驻；katex 只在正文首次出现数学公式时按需加载并挂载 texmath。

type MathPlugin = (md: unknown, options?: Record<string, unknown>) => void

function createRenderer(engine?: unknown, mathPlugin?: MathPlugin): MarkdownIt {
  const md = new MarkdownIt({
    html: true,    // 透传原始 HTML（LLM 直接输出交互式 HTML 的关键功能）
    breaks: true,  // \n → <br>，适配聊天场景的换行
    linkify: true, // 自动识别 URL 为可点击链接
  })

  // markdown-it 的 image token 渲染：![sticker](日常/xxx.webp) 走这里
  const defaultImageRule = md.renderer.rules.image
  md.renderer.rules.image = function (tokens, idx, options, env, self) {
    const token = tokens[idx]
    const src = token.attrGet('src')
    if (src) token.attrSet('src', resolveStickerSrc(src))
    if (defaultImageRule) return defaultImageRule(tokens, idx, options, env, self)
    return self.renderToken(tokens, idx, options)
  }

  // GFM 任务列表：- [x] 已完成 / - [ ] 未完成
  md.use(taskLists, { enabled: true })

  // 数学公式支持：$...$ / $$...$$ / \(...\) / \[...\]（katex 就绪后才挂载）
  if (engine && mathPlugin) {
    md.use(mathPlugin, {
      engine,
      delimiters: [
        'dollars',     // $...$ 和 $$...$$
        'parentheses', // \(...\)
        'brackets',    // \[...\]
      ],
      allow_escape: true,    // \$ 转义为字面 $ 符号
      katexOptions: {
        throwOnError: false, // 公式渲染失败时降级显示原文，不抛异常
      },
    })
  }

  // 自定义 fence 渲染器：```html 代码块渲染为实际 HTML，而非源代码显示
  // 内容先经过 sanitizeHtml，避免 LLM 通过 html 代码块注入脚本。
  // 其它语言输出带原始文本的占位容器，由 MarkdownImpl 挂载 React CodeBlock，
  // 这样行号、换行、复制和语法高亮共用同一套交互。
  const defaultCodeBlock = md.renderer.rules.code_block

  function parseFenceTitle(info: string): string | undefined {
    const match = /\b(?:title|filename)=["']([^"']+)["']/.exec(info)
    return match?.[1]?.trim() || undefined
  }

  function renderCodeHost(content: string, language: string, title?: string): string {
    const safeLanguage = md.utils.escapeHtml(language || 'text')
    const safeTitle = title ? ` data-title="${md.utils.escapeHtml(title)}"` : ''
    return `<div class="md-code-host" data-md-code-block="true" data-language="${safeLanguage}"${safeTitle}><pre><code>${md.utils.escapeHtml(content)}</code></pre></div>`
  }

  md.renderer.rules.fence = function (tokens, idx) {
    const token = tokens[idx]
    const info = token.info ? token.info.trim() : ''
    const lang = info.split(/\s+/)[0].toLowerCase()

    // ```html 代码块：输出原始内容作为实际 HTML（不包裹 <pre><code>）
    if (lang === 'html') {
      return sanitizeHtml(token.content)
    }

    return renderCodeHost(token.content, lang || 'text', parseFenceTitle(info))
  }

  md.renderer.rules.code_block = function (tokens, idx) {
    const token = tokens[idx]
    if (token) return renderCodeHost(token.content, 'text')
    return defaultCodeBlock ? defaultCodeBlock(tokens, idx, {}, {}, md.renderer) : ''
  }

  return md
}

const baseRenderer = createRenderer()

let mathRenderer: MarkdownIt | null = null
let mathLoadPromise: Promise<void> | null = null
const mathReadyListeners = new Set<() => void>()

/** katex 渲染器是否已就绪；未就绪时含公式的内容先按原文显示。 */
export function isMathRendererReady(): boolean {
  return mathRenderer !== null
}

export function subscribeMathRenderer(listener: () => void): () => void {
  mathReadyListeners.add(listener)
  return () => { mathReadyListeners.delete(listener) }
}

/**
 * 按需加载 katex 并挂载数学公式渲染器；失败时保持无公式渲染器，
 * 下次遇到含公式内容仍会重试。
 */
export function ensureMathRenderer(): Promise<void> {
  if (mathRenderer) return Promise.resolve()
  mathLoadPromise ??= Promise.all([import('katex'), import('markdown-it-texmath')])
    .then(([katexModule, texmathModule]) => {
      mathRenderer = createRenderer(katexModule.default, texmathModule.default)
      const listeners = [...mathReadyListeners]
      mathReadyListeners.clear()
      for (const listener of listeners) listener()
    })
    .catch(() => {
      mathLoadPromise = null
    })
  return mathLoadPromise
}

/**
 * 正文是否含数学公式标记（围栏代码块与行内代码之外）。
 * 检测偏保守：多判只多一点加载成本，漏判会让公式在渲染器就绪后仍不重算，
 * 因此宁可多触发。最终是否渲染为公式仍由 texmath 在渲染器里决定。
 */
export function contentHasMath(markdown: string): boolean {
  if (!markdown) return false
  let fence: string | null = null
  for (const rawLine of markdown.split('\n')) {
    const line = rawLine.trimStart()
    const fenceMatch = /^(`{3,}|~{3,})/.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      if (!fence) fence = marker
      else if (fence === marker) fence = null
      continue
    }
    if (fence) continue
    const withoutInlineCode = line.replace(/`[^`]*`/g, '')
    const withoutEscapedDollars = withoutInlineCode.replace(/\\\$/g, '')
    if (withoutEscapedDollars.includes('$$')) return true
    if (withoutEscapedDollars.includes('\\(') || withoutEscapedDollars.includes('\\[')) return true
    if (/\$[^$\n]+\$/.test(withoutEscapedDollars)) return true
  }
  return false
}

// ── 渲染缓存 ──────────────────────────────────────────────
// Map 保持插入顺序，满时删除最早插入的条目（FIFO 淘汰）
const RENDER_CACHE_MAX = 200
const renderCache = new Map<string, string>()
const rawRenderCache = new Map<string, string>()

function getCachedRender(input: string, sanitize = true): string {
  const cache = sanitize ? renderCache : rawRenderCache
  const needsMath = contentHasMath(input)
  // katex 未就绪：含公式的内容先按原文渲染且不落缓存，渲染器就绪后重算。
  const bypassCache = needsMath && !mathRenderer
  // 命中：删除再插入以刷新为"最新"（近似 LRU）
  if (!bypassCache && cache.has(input)) {
    const cached = cache.get(input)!
    cache.delete(input)
    cache.set(input, cached)
    return cached
  }
  if (bypassCache) void ensureMathRenderer()
  const renderer = needsMath && mathRenderer ? mathRenderer : baseRenderer
  // 贴纸标记先展开成 <img>，再走 markdown + 消毒
  const html = renderer.render(expandStickerTags(input))
  const output = sanitize ? sanitizeHtml(html) : html
  if (bypassCache) return output
  if (cache.size >= RENDER_CACHE_MAX) {
    // 删除最早插入的条目
    const firstKey = cache.keys().next().value
    if (firstKey !== undefined) {
      cache.delete(firstKey)
    }
  }
  cache.set(input, output)
  return output
}

export interface RenderMarkdownOptions {
  /** 是否对输出进行消毒（默认 true）。沙箱渲染可传 false 以保留原始交互式 HTML。 */
  sanitize?: boolean
}

export function renderMarkdown(content: string, options: RenderMarkdownOptions = {}): string {
  if (!content) return ''
  return getCachedRender(content, options.sanitize !== false)
}

/** 渲染 Markdown 但不进行消毒，用于 iframe 沙箱等隔离环境。 */
export function renderMarkdownRaw(content: string): string {
  if (!content) return ''
  return getCachedRender(content, false)
}

/**
 * 检测 Markdown 原文是否包含需要沙箱隔离的原始 HTML/JS/CSS。
 * 跳过非 HTML 围栏代码块内的内容；HTML 代码块（```html）内的内容仍接受沙箱检测。
 *
 * 触发隔离的条件：
 * - `<script>` — JS 脚本（v-html 不执行，iframe 才执行）
 * - `<style>` / `<link rel="stylesheet">` — 全局 CSS（泄漏到气泡外部）
 * - `onXxx="..."` — 内联事件处理器
 * - `href="javascript:..."` — 伪协议 URL
 * - `<iframe>` — 嵌入式框架
 */
export function contentNeedsIsolation(markdown: string): boolean {
  if (!markdown) return false
  let inCodeBlock = false
  let codeBlockLang = ''
  const lines = markdown.split('\n')
  for (const line of lines) {
    const trimmed = line.trimStart()
    // 切换围栏代码块状态，同时记录语言标签
    if (trimmed.startsWith('```')) {
      if (!inCodeBlock) {
        // 进入代码块：提取语言标签（``` 后的第一个词）
        codeBlockLang = trimmed.slice(3).trim().split(/\s+/)[0].toLowerCase()
      } else {
        // 退出代码块：重置语言标签
        codeBlockLang = ''
      }
      inCodeBlock = !inCodeBlock
      continue
    }

    // 跳过非 HTML 代码块内的内容
    if (inCodeBlock && codeBlockLang !== 'html') continue

    // 检查原始 <script> 标签
    if (/<script[\s>/]/i.test(line) || /<\/script>/i.test(line)) return true
    // 检查原始 <style> 标签（全局 CSS 泄漏）
    if (/<style[\s>/]/i.test(line) || /<\/style>/i.test(line)) return true
    // 检查 <link rel="stylesheet">（全局 CSS 泄漏）
    if (/<link[\s>]/i.test(line) && /rel\s*=\s*["']stylesheet["']/i.test(line)) return true
    // 检查内联事件处理器 onXxx="..." 及无引号形式（修复 ISOLATION-002：
    // 此前仅匹配带引号属性值，`onerror=alert(1)` 这类无引号写法会漏检）
    if (/\son\w+\s*=\s*["'][^"']*["']/i.test(line) || /\son\w+\s*=\s*[^"'\s>][^\s>]*/i.test(line)) return true
    // 检查内联 style 属性（修复 ISOLATION-001：全屏遮盖/视觉劫持风险，
    // 此前仅检测 <style> 标签，属性形式漏检）
    if (/\sstyle\s*=\s*["'][^"']*["']/i.test(line)) return true
    // 检查 javascript: URL（含无引号与单双引号形式）
    if (/href\s*=\s*["']?\s*javascript:/i.test(line)) return true
    // 检查 <iframe> 嵌入
    if (/<iframe[\s>/]/i.test(line)) return true
    // 检查 data:text/html 类嵌入（修复 ISOLATION-003：HTML 载荷的 data URI）
    if (/src\s*=\s*["']?\s*data:\s*text\/html/i.test(line)) return true
    // 检查 <meta http-equiv="refresh"> 自动跳转（防止注入主文档后浏览器自动导航）
    if (/<meta[^>]*http-equiv\s*=\s*["']?\s*refresh/i.test(line)) return true
    // 检查自动跳转脚本（location.href / window.location / window.open 赋值到外部）
    if (/(?:location\.href|window\.location|document\.location)\s*=/.test(line)) return true
  }
  return false
}

