/**
 * 素材库动作层：入库、发送到对话/画布/演示。
 *
 * 组件只调用这里，不直接拼 dataUrl、不直接碰 IndexedDB；来源面板（文件、浏览器、
 * 画布、演示）也复用同一套入库逻辑，保证 sourceKey 与能力判断一致。
 */
import { api } from '@/api'
import { emitContextItem } from '@/context/contextBus'
import { normalizeContextItem } from '@/context/contextItems'
import { useAssetStore, normalizeAssetDeliverySessionKey } from '@/stores/assets'
import { useWorkbenchStore } from '@/stores/workbench'
import type { AssetDeliveryTarget, AssetSourceKind, WorkbenchAsset } from '@/types/assets'
import type { BrowserDownload } from '@/types/desktop'
import { generateUUID } from '@/utils/env'
import { estimateAssetBytes, fileToPreparedImage, prepareAssetImage, readFileAsDataUrl } from './assetImage'
import { assetExtension, guessAssetMime, isDeliverableImage, normalizeAssetRecord } from './assetLibrary'

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg'])
const MAX_REFERENCE_SIZE = 2_000_000_000

export interface AssetImageMeta {
  name?: string
  sourceKind: AssetSourceKind
  sourceLabel: string
  sourceKey?: string
  path?: string
  url?: string
  rootId?: string
  workspacePath?: string
  size?: number
}

export interface AssetReferenceMeta {
  name: string
  mime?: string
  size?: number
  sourceKind: AssetSourceKind
  sourceLabel: string
  sourceKey?: string
  path?: string
  url?: string
  rootId?: string
  workspacePath?: string
}

export interface WorkspaceAssetInput {
  rootId: string
  rootPath: string
  relativePath: string
  name: string
  size: number
  rootLabel: string
}

function cleanAssetName(value: string | undefined, fallback: string): string {
  const base = (value ?? '').split(/[\\/]/).pop()?.trim() || fallback
  const printable = base.split('').filter((char) => char.charCodeAt(0) >= 32).join('')
  const sanitized = printable.replace(/[<>:"|?*]/g, '-').trim()
  return (sanitized || fallback).slice(0, 170)
}

function joinAbsolutePath(rootPath: string, relativePath: string): string {
  if (!relativePath) return rootPath
  const separator = rootPath.includes('\\') ? '\\' : '/'
  return `${rootPath.replace(/[\\/]$/, '')}${separator}${relativePath.split('/').join(separator)}`
}

function normalizeSize(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_REFERENCE_SIZE
    ? Math.round(value)
    : undefined
}

function buildAssetRecord(input: Omit<WorkbenchAsset, 'version' | 'createdAt' | 'id'>): WorkbenchAsset {
  const record = normalizeAssetRecord({
    version: 1,
    id: generateUUID(),
    createdAt: Date.now(),
    ...input,
  })
  if (!record) throw new Error('资料信息不完整，无法加入资料库')
  return record
}

async function persistAsset(asset: WorkbenchAsset): Promise<WorkbenchAsset> {
  await useAssetStore.getState().upsert(asset)
  return asset
}

export async function saveImageToLibrary(source: string, meta: AssetImageMeta): Promise<WorkbenchAsset> {
  const prepared = await prepareAssetImage(source)
  return persistAsset(buildAssetRecord({
    kind: 'image',
    name: cleanAssetName(meta.name, '图片.png'),
    mime: prepared.mime,
    size: normalizeSize(meta.size) ?? estimateAssetBytes(prepared.dataUrl),
    width: prepared.width,
    height: prepared.height,
    sourceKind: meta.sourceKind,
    sourceLabel: meta.sourceLabel.slice(0, 200),
    ...(meta.sourceKey ? { sourceKey: meta.sourceKey } : {}),
    dataUrl: prepared.dataUrl,
    ...(meta.path ? { path: meta.path } : {}),
    ...(meta.url ? { url: meta.url } : {}),
    ...(meta.rootId ? { rootId: meta.rootId } : {}),
    ...(meta.workspacePath ? { workspacePath: meta.workspacePath } : {}),
  }))
}

export async function saveImageFileToLibrary(file: File, meta: Omit<AssetImageMeta, 'name' | 'size'> & { name?: string }): Promise<WorkbenchAsset> {
  const prepared = await fileToPreparedImage(file)
  return persistAsset(buildAssetRecord({
    kind: 'image',
    name: cleanAssetName(meta.name ?? file.name, '图片.png'),
    mime: prepared.mime,
    size: file.size,
    width: prepared.width,
    height: prepared.height,
    sourceKind: meta.sourceKind,
    sourceLabel: meta.sourceLabel.slice(0, 200),
    ...(meta.sourceKey ? { sourceKey: meta.sourceKey } : {}),
    dataUrl: prepared.dataUrl,
    ...(meta.path ? { path: meta.path } : {}),
    ...(meta.url ? { url: meta.url } : {}),
    ...(meta.rootId ? { rootId: meta.rootId } : {}),
    ...(meta.workspacePath ? { workspacePath: meta.workspacePath } : {}),
  }))
}

export async function saveReferenceToLibrary(meta: AssetReferenceMeta): Promise<WorkbenchAsset> {
  const name = cleanAssetName(meta.name, '未命名文件')
  const record = buildAssetRecord({
    kind: 'file',
    name,
    mime: (meta.mime || guessAssetMime(name)).slice(0, 120),
    ...(normalizeSize(meta.size) !== undefined ? { size: normalizeSize(meta.size) } : {}),
    sourceKind: meta.sourceKind,
    sourceLabel: meta.sourceLabel.slice(0, 200),
    ...(meta.sourceKey ? { sourceKey: meta.sourceKey } : {}),
    ...(meta.path ? { path: meta.path } : {}),
    ...(meta.url ? { url: meta.url } : {}),
    ...(meta.rootId ? { rootId: meta.rootId } : {}),
    ...(meta.workspacePath ? { workspacePath: meta.workspacePath } : {}),
  })
  return persistAsset(record)
}

export function workspaceAssetSourceKey(rootId: string, relativePath: string): string {
  return `files:${rootId}:${relativePath}`
}

export async function saveWorkspaceFileToLibrary(input: WorkspaceAssetInput): Promise<WorkbenchAsset> {
  const sourceKey = workspaceAssetSourceKey(input.rootId, input.relativePath)
  const path = joinAbsolutePath(input.rootPath, input.relativePath)
  const sourceLabel = `文件 · ${input.rootLabel}`.slice(0, 200)
  const ext = assetExtension(input.name)
  if (IMAGE_EXTENSIONS.has(ext)) {
    const blob = await api.workspaceBlob(input.rootId, input.relativePath)
    if (blob.size > 20 * 1024 * 1024) throw new Error('图片超过 20MB，请先压缩后再导入资料库')
    const mime = blob.type.startsWith('image/') ? blob.type : guessAssetMime(input.name)
    const typed = new Blob([await blob.arrayBuffer()], { type: mime })
    const prepared = await prepareAssetImage(await readFileAsDataUrl(typed))
    return persistAsset(buildAssetRecord({
      kind: 'image',
      name: cleanAssetName(input.name, '图片.png'),
      mime: prepared.mime,
      size: blob.size,
      width: prepared.width,
      height: prepared.height,
      sourceKind: 'files',
      sourceLabel,
      sourceKey,
      dataUrl: prepared.dataUrl,
      path,
      rootId: input.rootId,
      workspacePath: input.relativePath,
    }))
  }
  return saveReferenceToLibrary({
    name: input.name,
    path,
    size: input.size,
    mime: guessAssetMime(input.name),
    sourceKind: 'files',
    sourceLabel,
    sourceKey,
    rootId: input.rootId,
    workspacePath: input.relativePath,
  })
}

export async function saveWorkspaceEntryToLibrary(
  root: { id: string; path: string; label: string },
  entry: { path: string; name: string; size: number },
): Promise<WorkbenchAsset> {
  return saveWorkspaceFileToLibrary({
    rootId: root.id,
    rootPath: root.path,
    relativePath: entry.path,
    name: entry.name,
    size: entry.size,
    rootLabel: root.label,
  })
}

function assetPageHost(url: string | undefined): string {
  if (!url) return '网页'
  try { return new URL(url).hostname || '网页' } catch { return '网页' }
}

export async function saveBrowserScreenshotToLibrary(dataUrl: string, url: string | undefined): Promise<WorkbenchAsset> {
  const host = assetPageHost(url)
  const now = new Date()
  const stamp = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((value) => String(value).padStart(2, '0'))
    .join('-')
  return saveImageToLibrary(dataUrl, {
    name: `${host}-截图-${stamp}.png`,
    sourceKind: 'browser',
    sourceLabel: `网页截图 · ${host}`,
    ...(url ? { url } : {}),
  })
}

export async function saveBrowserDownloadToLibrary(item: BrowserDownload): Promise<WorkbenchAsset> {
  return saveReferenceToLibrary({
    name: item.filename,
    size: item.totalBytes > 0 ? item.totalBytes : item.receivedBytes,
    path: item.path,
    ...(item.url ? { url: item.url } : {}),
    sourceKind: 'browser',
    sourceLabel: `浏览器下载 · ${assetPageHost(item.url)}`,
    sourceKey: `browser-download:${item.id}`,
  })
}

export type AssetChatOutcome = 'image' | 'file' | 'link'

/** 发送到当前会话输入框：有图片本体走图片附件，文件/网页走上下文引用。 */
export function sendAssetToChat(asset: WorkbenchAsset, sessionId: string | undefined): AssetChatOutcome | null {
  if (isDeliverableImage(asset) && asset.dataUrl) {
    window.dispatchEvent(new CustomEvent('maxma:add-image-ref', {
      detail: { dataUrl: asset.dataUrl, label: asset.name, sessionId },
    }))
    return 'image'
  }
  if (asset.path) {
    const item = normalizeContextItem({
      kind: 'file',
      label: asset.name,
      path: asset.path,
      ...(asset.url ? { url: asset.url } : {}),
    }, sessionId ?? '')
    if (!item) return null
    emitContextItem(item)
    return 'file'
  }
  if (asset.url && /^https?:\/\//i.test(asset.url)) {
    const item = normalizeContextItem({
      kind: 'web-link',
      label: asset.name,
      url: asset.url,
    }, sessionId ?? '')
    if (!item) return null
    emitContextItem(item)
    return 'link'
  }
  return null
}

/** 把图片素材投递给画布或演示：先入队再切换面板，面板挂载后消费。 */
export function sendAssetToPane(
  asset: WorkbenchAsset,
  target: AssetDeliveryTarget,
  sessionId: string | undefined,
): boolean {
  if (!isDeliverableImage(asset)) return false
  const sessionKey = normalizeAssetDeliverySessionKey(sessionId)
  const queued = useAssetStore.getState().queueDelivery(asset.id, target, sessionKey)
  if (!queued) return false
  const workbench = useWorkbenchStore.getState()
  workbench.open()
  workbench.setTab(target, sessionId)
  return true
}
