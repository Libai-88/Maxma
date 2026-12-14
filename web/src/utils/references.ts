/** 文件引用 */
export interface FileRef {
  type: 'file'
  label: string
  path: string
  blocked?: boolean
  blockedReason?: string
}

/** 文件夹引用 */
export interface FolderRef {
  type: 'folder'
  label: string
  path: string
  blocked?: boolean
  blockedReason?: string
}

/** 文本引用（右键引用已有消息内容） */
export interface CiteRef {
  type: 'cite'
  label: string
  text: string
}

/** 网页链接引用（保留供后续使用） */
export interface WebLinkRef {
  type: 'web_link'
  label: string
  url: string
  domain: string
}

/** 内置工具引用 */
export interface ToolRef {
  type: 'tool'
  label: string
  name: string
}

/** 图片引用（拖拽/粘贴/选择图片） */
export interface ImageRef {
  type: 'image'
  label: string
  /** 上传后的服务端路径 */
  path: string
  /** 本地预览 URL（object URL 或 data URL） */
  preview: string
}

/** 选区引用（引用对话中已发送消息的文本片段） */
export interface SelectionRef {
  type: 'selection'
  label: string
  preview: string
}

/**
 * 工作台上下文引用（C5）：文件/网页选区/画布元素/代码符号/命令输出统一走这里。
 * 正文放在 `text`，来源放在 `path`/`url`，模型能从 JSON 里直接读到内容与出处。
 */
export interface ContextRef {
  type: 'context'
  label: string
  kind: string
  text: string
  path?: string
  url?: string
}

export type ParsedRef = FileRef | FolderRef | CiteRef | WebLinkRef | ToolRef | ImageRef | SelectionRef | ContextRef

export interface ParseResult {
  cleanText: string
  refs: ParsedRef[]
}

const REFS_START = '__refs__'
const REFS_END = '__/refs__'

export function parseReferences(text: string): ParseResult {
  const startIdx = text.lastIndexOf(REFS_START)
  if (startIdx === -1) {
    return { cleanText: text, refs: [] }
  }

  const endIdx = text.indexOf(REFS_END, startIdx + REFS_START.length)
  if (endIdx === -1) {
    return { cleanText: text, refs: [] }
  }

  const json = text.slice(startIdx + REFS_START.length, endIdx)
  let refs: ParsedRef[]
  try {
    refs = JSON.parse(json)
    if (!Array.isArray(refs)) {
      return { cleanText: text, refs: [] }
    }
  } catch {
    return { cleanText: text, refs: [] }
  }

  const before = text.slice(0, startIdx)
  const cleanText = before.replace(/\n{3,}/g, '\n\n').trim()

  return { cleanText, refs }
}

/**
 * @file 展开后 pi 会把 `<file name="...">内容</file>` 原样写进历史。
 * 历史气泡不该把文件正文摊给用户看：还原成 `@路径`，展开失败则附一句原因。
 */
const AT_FILE_BLOCK_RE = /<file name="([^"]+)"(?: type="[^"]+")?(?: error="([^"]*)")?>\s*[\s\S]*?<\/file>\s*/g

export function stripAtFileMarkers(text: string): string {
  return text
    .replace(AT_FILE_BLOCK_RE, (_whole, name: string, error: string | undefined) => {
      const token = /\s/.test(name) ? `@"${name}"` : `@${name}`
      return error ? `${token}（未展开：${error}）` : token
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 行为偏好是发给模型的内部上下文，由后端追加在用户消息尾部；历史气泡和会话名
 * 不该把它当成用户原话展示。只切第一个注入头，保留用户真正输入的前缀。
 */
const EVOLUTION_HEADER = '[Maxma 行为偏好：仅以下与本次请求相关的长期偏好适用]'

export function stripInjectedContext(text: string): string {
  const index = text.indexOf(EVOLUTION_HEADER)
  if (index < 0) return text
  return text.slice(0, index).replace(/\n{3,}/g, '\n\n').trim()
}

function buildRefsBlock(refs: ParsedRef[]): string {
  if (refs.length === 0) return ''
  return `\n\n${REFS_START}${JSON.stringify(refs)}${REFS_END}`
}

/** 构造前端自动追加的 ISO 时间尾缀，如（2026-06-10 Wed 14:30） */
export function buildTimestamp(): string {
  const now = new Date()
  const y = now.getFullYear()
  const mo = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const wd = weekdays[now.getDay()]
  return `（${y}-${mo}-${d} ${wd} ${hh}:${mm}）`
}

/**
 * 构建 WebSocket 发送用的平面字符串（结构化 → 序列化）。
 *
 * ⚠️ SLASH-PASSTHROUGH-001：**斜杠命令原样返回，不追加任何东西**。
 *
 * pi 把「整条消息是 `/name` 或 `/name args`」识别为命令（`session.prompt` 的
 * expandPromptTemplates，默认开），据此分发扩展命令（`pi.registerCommand`）
 * 与 prompt templates（`~/.pi/agent/prompts/*.md`）。尾部一旦被追加时间戳，
 * 命令就退化成普通文本发给模型——实测症状是扩展的 `/probe-confirm` 变成
 * "（发生错误，回复未完成）"，因为模型收到了 `/probe-confirm（2026-11-13 …）`。
 *
 * 判定与后端 `chat-ws.ts` 的 `isSlashCommand` 同源，两侧必须一致：
 * 前端决定"发什么"，后端决定"要不要富化"，任一侧漏了都会让命令失效。
 */
const SLASH_COMMAND_RE = /^\/[a-z][\w-]*(\s[\s\S]*)?$/i

export function buildFlatMessage(text: string, timestamp: string, refs: ParsedRef[]): string {
  if (SLASH_COMMAND_RE.test(text.trim())) return text.trim()
  // 只贴图/只挂文件时正文为空：不要把时间戳当成正文发给模型。
  const base = text.trim() ? text + timestamp : ''
  if (refs.length === 0) return base
  return base + buildRefsBlock(refs)
}
