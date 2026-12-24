/**
 * 素材库纯函数层：校验、来源文案、发送能力判断。
 *
 * 不触碰 IndexedDB 或 DOM，便于在测试里独立验证；存储与界面都复用这里的口径。
 */
import type { AssetDelivery, AssetDeliveryTarget, AssetKind, AssetSourceKind, WorkbenchAsset } from '@/types/assets'

export const ASSET_KINDS: readonly AssetKind[] = ['image', 'file']
export const ASSET_SOURCE_KINDS: readonly AssetSourceKind[] = ['files', 'browser', 'canvas', 'deck', 'import']
export const ASSET_DELIVERY_TARGETS: readonly AssetDeliveryTarget[] = ['canvas', 'deck']

export const MAX_ASSET_ITEMS = 200
export const MAX_ASSET_IMAGE_DATA_URL = 8_000_000
export const MAX_ASSET_NAME = 180
export const MAX_ASSET_TEXT = 4000

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  ts: 'text/typescript',
}

function clip(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.slice(0, max)
}

function finitePositive(value: unknown, max = 100_000): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max
    ? Math.round(value)
    : undefined
}

function nonNegative(value: unknown, max = Number.MAX_SAFE_INTEGER): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max
    ? Math.round(value)
    : undefined
}

export function guessAssetMime(name: string): string {
  const lower = name.toLowerCase()
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : ''
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

export function assetExtension(name: string): string {
  const lower = name.toLowerCase()
  return lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : ''
}

export function assetSourceShort(sourceKind: AssetSourceKind): string {
  switch (sourceKind) {
    case 'files': return '文件'
    case 'browser': return '网页'
    case 'canvas': return '画布'
    case 'deck': return '演示'
    case 'import': return '导入'
  }
}

export function isDeliverableImage(asset: Pick<WorkbenchAsset, 'kind' | 'dataUrl'> | null | undefined): boolean {
  return Boolean(
    asset
    && asset.kind === 'image'
    && typeof asset.dataUrl === 'string'
    && asset.dataUrl.startsWith('data:image/')
    && asset.dataUrl.length <= MAX_ASSET_IMAGE_DATA_URL,
  )
}

export interface AssetSendTargets {
  chat: boolean
  canvas: boolean
  deck: boolean
  reveal: boolean
  external: boolean
}

/** 判断一张素材卡片能提供哪些出口；界面据此禁用不可用项。 */
export function assetSendTargets(asset: WorkbenchAsset): AssetSendTargets {
  const image = isDeliverableImage(asset)
  const hasPath = typeof asset.path === 'string' && asset.path.trim().length > 0
  const hasUrl = typeof asset.url === 'string' && /^https?:\/\//i.test(asset.url)
  return {
    chat: image || hasPath || hasUrl,
    canvas: image,
    deck: image,
    reveal: hasPath,
    external: hasPath,
  }
}

/** 归一化单条素材；未知/损坏字段直接丢弃，图片素材必须带合法 dataUrl。 */
export function normalizeAssetRecord(value: unknown): WorkbenchAsset | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (raw.version !== 1) return null
  const id = clip(raw.id, 128)
  const name = clip(raw.name, MAX_ASSET_NAME)
  const kind = ASSET_KINDS.includes(raw.kind as AssetKind) ? raw.kind as AssetKind : null
  const sourceKind = ASSET_SOURCE_KINDS.includes(raw.sourceKind as AssetSourceKind)
    ? raw.sourceKind as AssetSourceKind
    : null
  const sourceLabel = clip(raw.sourceLabel, 200)
  const createdAt = finitePositive(raw.createdAt, 8_640_000_000_000)
  if (!id || !name || !kind || !sourceKind || !sourceLabel || !createdAt) return null

  const dataUrl = typeof raw.dataUrl === 'string' ? raw.dataUrl : undefined
  const path = clip(raw.path, MAX_ASSET_TEXT)
  const url = clip(raw.url, MAX_ASSET_TEXT)
  if (kind === 'image') {
    if (!dataUrl || !dataUrl.startsWith('data:image/') || dataUrl.length > MAX_ASSET_IMAGE_DATA_URL) return null
  } else if (!path && !url) {
    return null
  }
  const imageData = kind === 'image' ? dataUrl : undefined

  const mime = clip(raw.mime, 120)
    ?? (kind === 'image' && dataUrl ? dataUrl.slice(5, dataUrl.indexOf(';')) : guessAssetMime(name))
  const width = finitePositive(raw.width, 20_000)
  const height = finitePositive(raw.height, 20_000)
  const size = nonNegative(raw.size, 2_000_000_000)
  const sourceKey = clip(raw.sourceKey, 600)
  const rootId = clip(raw.rootId, 128)
  const workspacePath = clip(raw.workspacePath, MAX_ASSET_TEXT)

  return {
    version: 1,
    id,
    kind,
    name,
    mime: mime || 'application/octet-stream',
    createdAt,
    sourceKind,
    sourceLabel,
    ...(size !== undefined ? { size } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(sourceKey ? { sourceKey } : {}),
    ...(imageData ? { dataUrl: imageData } : {}),
    ...(path ? { path } : {}),
    ...(rootId ? { rootId } : {}),
    ...(workspacePath ? { workspacePath } : {}),
    ...(url ? { url } : {}),
  }
}

export function normalizeDeliveryRecord(value: unknown): AssetDelivery | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const id = clip(raw.id, 128)
  const assetId = clip(raw.assetId, 128)
  const target = ASSET_DELIVERY_TARGETS.includes(raw.target as AssetDeliveryTarget)
    ? raw.target as AssetDeliveryTarget
    : null
  const sessionKey = clip(raw.sessionKey, 128)
  const createdAt = finitePositive(raw.createdAt, 8_640_000_000_000)
  if (!id || !assetId || !target || !sessionKey || !createdAt) return null
  return { id, assetId, target, sessionKey, createdAt }
}

export type LibraryScope = 'all' | 'session' | 'saved'
export type LibraryKindFilter = 'all' | 'image' | 'text' | 'file'

export interface UnifiedLibraryItem {
  key: string
  origin: 'material' | 'asset'
  id: string
  title: string
  kind: 'image' | 'text' | 'file'
  summary: string
  source: string
  bytes: number
  createdAt: number
  asset?: WorkbenchAsset
}

/** 把会话材料与跨会话收藏合成一条时间线，不改写任一底层存储。 */
export function buildUnifiedLibraryItems(
  assets: readonly WorkbenchAsset[],
  materials: readonly {
    id: string
    kind: 'image' | 'text'
    title: string
    summary?: string
    source?: string
    bytes: number
    createdAt: number
  }[],
): UnifiedLibraryItem[] {
  const merged: UnifiedLibraryItem[] = [
    ...materials.map((item) => ({
      key: `material:${item.id}`,
      origin: 'material' as const,
      id: item.id,
      title: item.title,
      kind: item.kind,
      summary: item.summary ?? '',
      source: item.source ?? '',
      bytes: item.bytes,
      createdAt: item.createdAt,
    })),
    ...assets.map((asset) => ({
      key: `asset:${asset.id}`,
      origin: 'asset' as const,
      id: asset.id,
      title: asset.name,
      kind: asset.kind,
      summary: asset.sourceLabel,
      source: asset.sourceLabel,
      bytes: asset.size ?? 0,
      createdAt: asset.createdAt,
      asset,
    })),
  ]
  return merged.sort((a, b) => b.createdAt - a.createdAt)
}

export function filterUnifiedLibraryItems(
  items: readonly UnifiedLibraryItem[],
  scope: LibraryScope,
  kind: LibraryKindFilter,
  query: string,
): UnifiedLibraryItem[] {
  const needle = query.trim().toLowerCase()
  return items.filter((item) => {
    if (scope === 'session' && item.origin !== 'material') return false
    if (scope === 'saved' && item.origin !== 'asset') return false
    if (kind !== 'all' && item.kind !== kind) return false
    if (!needle) return true
    const haystack = `${item.title} ${item.summary} ${item.source} ${item.asset?.path ?? ''} ${item.asset?.url ?? ''}`.toLowerCase()
    return haystack.includes(needle)
  })
}
