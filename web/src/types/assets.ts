/**
 * 工作台统一素材库的数据模型。
 *
 * 素材只记录「来源 + 可用内容」：图片带 dataUrl，文件/导出物带绝对路径或网页地址。
 * 源文件仍在原处，移除素材不会删除磁盘文件或原网页。
 */

export type AssetKind = 'image' | 'file'

export type AssetSourceKind = 'files' | 'browser' | 'canvas' | 'deck' | 'import'

export type AssetDeliveryTarget = 'canvas' | 'deck'

export interface WorkbenchAsset {
  version: 1
  id: string
  kind: AssetKind
  name: string
  mime: string
  size?: number
  width?: number
  height?: number
  sourceKind: AssetSourceKind
  sourceLabel: string
  createdAt: number
  /** 同一来源再次入库时替换旧记录，避免重复。 */
  sourceKey?: string
  /** 仅图片素材持有；长度上限与演示图片槽位一致。 */
  dataUrl?: string
  /** 工作区文件、导出文件或浏览器下载的绝对路径。 */
  path?: string
  /** 工作区根 ID 与相对路径，用于追溯来源。 */
  rootId?: string
  workspacePath?: string
  /** 来源网页地址。 */
  url?: string
}

export type PaneInsertContent =
  | { kind: 'image'; name: string; dataUrl: string; mime: string; width?: number; height?: number; materialId?: string }
  | { kind: 'text'; name: string; text: string; materialId?: string }

export type AssetDelivery = {
  id: string
  target: AssetDeliveryTarget
  sessionKey: string
  createdAt: number
} & (
  | { assetId: string; materialId?: never }
  | { materialId: string; content: PaneInsertContent; assetId?: never }
)
