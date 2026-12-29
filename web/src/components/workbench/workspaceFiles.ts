/**
 * workspaceFiles.ts — 工作区文件面板的纯函数层。
 *
 * 从 FilesPane 抽出来：那些函数只吃参数、不碰 React 状态，放在组件里既撑大了
 * 组件文件，又让它们只能靠渲染才能被测到。
 */
import { normalizeContextItem } from '@/context/contextItems'
import { emitContextItem } from '@/context/contextBus'
import { extOf } from '@/lib/fileMeta'
import type { PreviewData } from './FilePreview'
import type { OfficeSelection } from './OfficePreview'

export const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg'])
export const MARKDOWN_EXT = new Set(['md', 'markdown'])
export const OFFICE_EXT = new Set(['docx', 'xlsx', 'pptx'])

export function opensInReadingView(path: string): boolean {
  const ext = extOf(path)
  return ext === 'pdf' || ext === 'txt' || MARKDOWN_EXT.has(ext) || OFFICE_EXT.has(ext)
}

/**
 * 把相对路径拼到根目录上，分隔符跟随根目录本身。
 *
 * 根目录可能是 Windows 的 `C:\x`，也可能是 POSIX 的 `/x`；相对路径内部一律用 `/`
 * （后端约定），这里按根目录的风格还原。
 */
export function joinAbsolute(rootPath: string, relative: string): string {
  if (!relative) return rootPath
  const separator = rootPath.includes('\\') ? '\\' : '/'
  return `${rootPath.replace(/[\\/]$/, '')}${separator}${relative.split('/').join(separator)}`
}

/** C5：文件/文件夹引用统一走上下文总线，不再各自发一套事件。 */
export function emitFileContext(
  path: string,
  label: string,
  sessionId: string | undefined,
  kind: 'file' | 'folder' = 'file',
): void {
  const item = normalizeContextItem({ kind, path, label }, sessionId ?? '')
  if (item) emitContextItem(item)
}

/** Office 选区（段落或单元格）显式进入对话上下文，整篇文档不自动引用。 */
export function emitOfficeSelectionContext(
  rootPath: string,
  tabPath: string,
  fileName: string,
  selection: OfficeSelection,
  sessionId: string | undefined,
): boolean {
  const location = selection.cell
    ? `${selection.sheet ?? '工作表'}!${selection.cell}`
    : selection.slide
      ? `第 ${selection.slide} 页`
      : ''
  const label = location ? `${fileName} · ${location}` : `${fileName} · 选区`
  const text = selection.text.trim() || (selection.cell ? `（空单元格 ${location}）` : '')
  const meta: Record<string, string> = {}
  if (selection.slide) meta['幻灯片'] = `第 ${selection.slide} 页`
  if (selection.sheet) meta['工作表'] = selection.sheet
  if (selection.cell) meta['单元格'] = selection.cell
  const item = normalizeContextItem({
    kind: 'office-paragraph',
    label,
    path: joinAbsolute(rootPath, tabPath),
    text,
    ...(Object.keys(meta).length ? { meta } : {}),
  }, sessionId ?? '')
  if (!item) return false
  emitContextItem(item)
  return true
}

/** 预览里的 blob URL 必须显式释放，否则整面板关掉后仍持有内存。 */
export function disposePreview(preview: PreviewData | undefined): void {
  if (preview && (preview.kind === 'image' || preview.kind === 'pdf')) {
    URL.revokeObjectURL(preview.url)
  }
}

/** 写盘冲突识别：后端返回 409 / FILE_CONFLICT / 外部修改 时都算冲突。 */
export function isConflictMessage(message: string): boolean {
  return message.includes('外部修改') || message.includes('409') || message.includes('FILE_CONFLICT')
}

/** 不可预览的二进制文件提示（后端报「二进制」或 `BINARY`）。 */
export function isBinaryMessage(message: string): boolean {
  return message.includes('二进制') || message.includes('BINARY')
}

/** 预览形状：markdown 与纯文本都带 hash（保存时做 If-Match 的基础）。 */
export function textPreviewOf(name: string, content: string, hash: string): PreviewData {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
  return MARKDOWN_EXT.has(ext)
    ? { kind: 'markdown', content, hash }
    : { kind: 'text', content, hash }
}
