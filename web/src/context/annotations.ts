/**
 * annotations.ts — 工作台统一批注模型（纯函数层）。
 *
 * 文件、PDF、浏览器、画布、diff 和计划步骤都产出一份 WorkbenchAnnotation，
 * 再通过 annotationToContextItem() 转成普通上下文引用送进输入框。
 * 批注不直接写文件，也不自动发送消息；修改仍由用户提交后交给 Agent 工具完成。
 */

import {
  normalizeContextItem,
  type ContextAnnotation,
  type ContextItem,
} from './contextItems'

export const ANNOTATION_SURFACES = [
  'office',
  'pdf',
  'browser',
  'canvas',
  'diff',
  'plan',
  'deck',
] as const

export type AnnotationSurface = typeof ANNOTATION_SURFACES[number]

export type AnnotationStatus = 'queued' | 'sent' | 'review' | 'resolved'

export const MAX_ANNOTATION_COMMENT = 2_000
export const MAX_ANNOTATION_QUOTE = 4_000
export const MAX_ANNOTATIONS_PER_SESSION = 100
export const MAX_ANNOTATION_MESSAGES = 40

export interface AnnotationTarget {
  surface: AnnotationSurface
  label: string
  path?: string
  url?: string
  quote?: string
  format?: string
  rootId?: string
  fileHash?: string
  /** 页码、工作表/单元格、幻灯片、段落、选择器、diff 行、计划步骤等。 */
  meta?: Record<string, string | number>
}

export interface AnnotationMessageMeta {
  tools?: string[]
  files?: string[]
}

export interface AnnotationMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  meta?: AnnotationMessageMeta
}

export interface WorkbenchAnnotation {
  id: string
  sessionId: string
  target: AnnotationTarget
  comment: string
  status: AnnotationStatus
  createdAt: number
  updatedAt: number
  messages: AnnotationMessage[]
}

function clip(value: string, limit: number): string {
  const trimmed = value.trim()
  if (trimmed.length <= limit) return trimmed
  return `${trimmed.slice(0, limit)}…`
}

function shortHash(value: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function cleanMeta(value: unknown): Record<string, string | number> | undefined {
  const record = asRecord(value)
  if (!record) return undefined
  const out: Record<string, string | number> = {}
  for (const [key, raw] of Object.entries(record)) {
    if (typeof raw === 'string' && raw.trim()) out[key.slice(0, 40)] = raw.slice(0, 500)
    else if (typeof raw === 'number' && Number.isFinite(raw)) out[key.slice(0, 40)] = raw
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function normalizeTarget(raw: unknown): AnnotationTarget | null {
  const record = asRecord(raw)
  if (!record) return null
  const surface = ANNOTATION_SURFACES.includes(record.surface as AnnotationSurface)
    ? record.surface as AnnotationSurface
    : null
  if (!surface) return null
  const label = typeof record.label === 'string' && record.label.trim()
    ? record.label.trim().slice(0, 160)
    : ''
  if (!label) return null
  const quote = typeof record.quote === 'string' && record.quote.trim()
    ? clip(record.quote, MAX_ANNOTATION_QUOTE)
    : undefined
  const path = typeof record.path === 'string' && record.path.trim() ? record.path : undefined
  const url = typeof record.url === 'string' && record.url.trim() ? record.url : undefined
  if (!path && !url && !quote) return null
  const meta = cleanMeta(record.meta)
  return {
    surface,
    label,
    ...(path ? { path } : {}),
    ...(url ? { url } : {}),
    ...(quote ? { quote } : {}),
    ...(typeof record.format === 'string' && record.format ? { format: record.format } : {}),
    ...(typeof record.rootId === 'string' && record.rootId ? { rootId: record.rootId } : {}),
    ...(typeof record.fileHash === 'string' && record.fileHash ? { fileHash: record.fileHash } : {}),
    ...(meta ? { meta } : {}),
  }
}

function normalizeMessageMeta(value: unknown): AnnotationMessageMeta | undefined {
  const record = asRecord(value)
  if (!record) return undefined
  const clean = (raw: unknown): string[] | undefined => {
    if (!Array.isArray(raw)) return undefined
    const list = [...new Set(raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim().slice(0, 200)))].slice(0, 20)
    return list.length > 0 ? list : undefined
  }
  const tools = clean(record.tools)
  const files = clean(record.files)
  if (!tools && !files) return undefined
  return { ...(tools ? { tools } : {}), ...(files ? { files } : {}) }
}

export function normalizeAnnotationMessage(raw: unknown): AnnotationMessage | null {
  const record = asRecord(raw)
  if (!record) return null
  const role = record.role === 'user' || record.role === 'assistant' ? record.role : null
  const content = typeof record.content === 'string' && record.content.trim()
    ? record.content.trim().slice(0, 16_000)
    : ''
  if (!role || !content) return null
  const createdAt = typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)
    ? record.createdAt
    : Date.now()
  const meta = normalizeMessageMeta(record.meta)
  return {
    id: typeof record.id === 'string' && record.id ? record.id.slice(0, 80) : `msg_${shortHash(`${role}|${content}`)}`,
    role,
    content,
    createdAt,
    ...(meta ? { meta } : {}),
  }
}

export function normalizeAnnotation(raw: unknown, sessionId: string): WorkbenchAnnotation | null {
  const record = asRecord(raw)
  if (!record) return null
  const target = normalizeTarget(record.target)
  if (!target) return null
  const comment = typeof record.comment === 'string' && record.comment.trim()
    ? clip(record.comment, MAX_ANNOTATION_COMMENT)
    : ''
  if (!comment) return null
  const status: AnnotationStatus = record.status === 'sent' || record.status === 'review' || record.status === 'resolved'
    ? record.status
    : 'queued'
  const createdAt = typeof record.createdAt === 'number' && Number.isFinite(record.createdAt) ? record.createdAt : Date.now()
  const updatedAt = typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : createdAt
  const messages = Array.isArray(record.messages)
    ? record.messages.map(normalizeAnnotationMessage).filter((item): item is AnnotationMessage => Boolean(item)).slice(-MAX_ANNOTATION_MESSAGES)
    : []
  return {
    id: typeof record.id === 'string' && record.id ? record.id.slice(0, 80) : `ann_${shortHash(`${sessionId}|${target.label}|${comment}`)}`,
    sessionId: typeof record.sessionId === 'string' && record.sessionId ? record.sessionId : sessionId,
    target,
    comment,
    status,
    createdAt,
    updatedAt,
    messages,
  }
}

export function createAnnotation(params: {
  id: string
  sessionId: string
  target: AnnotationTarget
  comment: string
  now?: number
}): WorkbenchAnnotation | null {
  const comment = params.comment.trim()
  if (!comment) return null
  const target = normalizeTarget(params.target)
  if (!target) return null
  const now = params.now ?? Date.now()
  return {
    id: params.id.slice(0, 80),
    sessionId: params.sessionId,
    target,
    comment: clip(comment, MAX_ANNOTATION_COMMENT),
    status: 'queued',
    createdAt: now,
    updatedAt: now,
    messages: [{
      id: `msg_${shortHash(`${params.id}|user|${comment}`)}`,
      role: 'user',
      content: clip(comment, MAX_ANNOTATION_COMMENT),
      createdAt: now,
    }],
  }
}

export function annotationContextAnnotation(annotation: WorkbenchAnnotation): ContextAnnotation {
  return {
    id: annotation.id,
    surface: annotation.target.surface,
    comment: annotation.comment,
    targetLabel: annotation.target.label,
  }
}

export function annotationToContextItem(annotation: WorkbenchAnnotation): ContextItem | null {
  const target = annotation.target
  const meta: Record<string, string> = {}
  if (target.meta) {
    for (const [key, value] of Object.entries(target.meta)) meta[key] = String(value)
  }
  if (target.fileHash) meta['文件版本'] = target.fileHash
  if (target.format) meta['格式'] = target.format
  const assistantHistory = annotation.messages
    .filter((message) => message.role === 'assistant')
    .map((message) => message.content)
    .join('\n\n')
  const textParts = [
    target.quote ?? '',
    assistantHistory ? `AI 回复记录：\n${assistantHistory}` : '',
  ].filter(Boolean)
  const text = textParts.join('\n\n') || annotation.comment
  return normalizeContextItem({
    kind: 'workbench-annotation',
    label: target.label,
    ...(target.path ? { path: target.path } : {}),
    ...(target.url ? { url: target.url } : {}),
    text,
    meta: Object.keys(meta).length > 0 ? meta : undefined,
    annotation: annotationContextAnnotation(annotation),
  }, annotation.sessionId)
}

export function annotationStatusLabel(status: AnnotationStatus): string {
  switch (status) {
    case 'queued': return '待发送'
    case 'sent': return '已发送'
    case 'review': return '需核对'
    case 'resolved': return '已解决'
  }
}

export function appendAnnotationMessage(
  annotation: WorkbenchAnnotation,
  message: Omit<AnnotationMessage, 'id' | 'createdAt'> & { createdAt?: number },
  now = Date.now(),
): WorkbenchAnnotation {
  const content = message.content.trim().slice(0, 16_000)
  if (!content) return annotation
  const createdAt = message.createdAt ?? now
  const nextMessage: AnnotationMessage = {
    id: `msg_${shortHash(`${annotation.id}|${message.role}|${content}|${createdAt}`)}`,
    role: message.role,
    content,
    createdAt,
    ...(message.meta ? { meta: message.meta } : {}),
  }
  const messages = [...annotation.messages, nextMessage].slice(-MAX_ANNOTATION_MESSAGES)
  return { ...annotation, messages, updatedAt: now }
}

/**
 * 文件内容变化后，把已关联旧版本的批注标成“需核对”，不自动套用旧位置。
 * 未携带 fileHash 的旧批注保持原状态，避免把浏览器/画布批注误伤。
 */
export function markAnnotationsForFileChange(
  annotations: WorkbenchAnnotation[],
  path: string,
  newHash: string | undefined,
  now = Date.now(),
): WorkbenchAnnotation[] {
  if (!path || !newHash) return annotations
  let changed = false
  const next = annotations.map((annotation) => {
    if (annotation.target.path !== path || annotation.status === 'resolved') return annotation
    if (!annotation.target.fileHash || annotation.target.fileHash === newHash) return annotation
    changed = true
    return { ...annotation, status: 'review' as const, updatedAt: now }
  })
  return changed ? next : annotations
}

export function annotationSurfaceLabel(surface: AnnotationSurface): string {
  switch (surface) {
    case 'browser': return '内置浏览器'
    case 'pdf': return 'PDF 文档'
    case 'canvas': return '设计画布'
    case 'deck': return '演示文稿'
    case 'diff': return '代码变更'
    case 'plan': return '执行计划'
    default: return '工作区文件'
  }
}

export function annotationThreadText(annotation: WorkbenchAnnotation): string {
  const lines: string[] = [
    `[工作台批注] ${annotation.target.label}`,
    `来源：${annotationSurfaceLabel(annotation.target.surface)}`,
  ]
  if (annotation.target.path) lines.push(`路径：${annotation.target.path}`)
  if (annotation.target.url) lines.push(`地址：${annotation.target.url}`)
  if (annotation.target.meta) {
    for (const [key, value] of Object.entries(annotation.target.meta)) lines.push(`${key}：${value}`)
  }
  if (annotation.target.quote) lines.push('', `原文：${annotation.target.quote}`)
  lines.push('', `用户批注：${annotation.comment}`)
  for (const message of annotation.messages.filter((item) => item.role === 'assistant')) {
    lines.push('', `AI 回复：${message.content}`)
  }
  return lines.join('\n')
}
