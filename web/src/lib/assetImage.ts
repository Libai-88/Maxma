/**
 * 把图片文件 / dataUrl 整理为可直接预览和投递的素材图。
 *
 * 超长边缩到 1800px；超过 3.5MB 或 GIF 会重新编码为 WebP/PNG。
 * 最终 dataUrl 控制在演示图片槽位允许的 8,000,000 字符以内。
 */
import { MAX_ASSET_IMAGE_DATA_URL } from './assetLibrary'

export interface PreparedAssetImage {
  dataUrl: string
  mime: string
  width: number
  height: number
}

const MAX_SOURCE_FILE_BYTES = 20 * 1024 * 1024
const MAX_SOURCE_DATA_URL = 28_000_000
const MAX_EDGE = 1800
const RECODE_THRESHOLD = 3_500_000

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('图片解码失败'))
    image.src = src
  })
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return 0
  const body = dataUrl.length - comma - 1
  const padding = dataUrl.endsWith('==') ? 2 : dataUrl.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor(body * 3 / 4) - padding)
}

export async function prepareAssetImage(
  source: string,
  maxEdge = MAX_EDGE,
  options?: { rasterOnly?: boolean },
): Promise<PreparedAssetImage> {
  if (!source.startsWith('data:image/')) throw new Error('仅支持图片素材')
  if (source.length > MAX_SOURCE_DATA_URL) throw new Error('图片超过 20MB，请先压缩后再导入')
  const image = await loadImage(source)
  const naturalWidth = image.naturalWidth || image.width
  const naturalHeight = image.naturalHeight || image.height
  if (!naturalWidth || !naturalHeight) throw new Error('图片尺寸无效')
  const mime = source.slice(5, source.indexOf(';'))
  const scale = Math.min(1, maxEdge / Math.max(naturalWidth, naturalHeight))
  let dataUrl = source
  let width = naturalWidth
  let height = naturalHeight
  const needsRaster = options?.rasterOnly && !/^data:image\/(?:png|jpeg|webp);base64,/.test(source)
  if (scale < 1 || source.length > RECODE_THRESHOLD || mime === 'image/gif' || needsRaster) {
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(naturalHeight * scale))
    width = canvas.width
    height = canvas.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('当前环境不支持图片处理')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const webp = canvas.toDataURL('image/webp', 0.9)
    dataUrl = webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png')
  }
  if (dataUrl.length > MAX_ASSET_IMAGE_DATA_URL) {
    if (maxEdge > 1280) return prepareAssetImage(dataUrl, 1280, options)
    throw new Error(`图片过大（约 ${Math.max(1, Math.round(estimateDataUrlBytes(dataUrl) / 1024 / 1024))}MB），请压缩后再导入`)
  }
  return {
    dataUrl,
    mime: dataUrl.slice(5, dataUrl.indexOf(';')),
    width,
    height,
  }
}

export function assertImageFile(file: File): void {
  if (!file.type.startsWith('image/')) throw new Error('仅支持图片文件')
  if (file.size > MAX_SOURCE_FILE_BYTES) throw new Error('图片超过 20MB，请先压缩后再导入')
}

export async function fileToPreparedImage(file: File, maxEdge = MAX_EDGE): Promise<PreparedAssetImage> {
  assertImageFile(file)
  return prepareAssetImage(await readFileAsDataUrl(file), maxEdge)
}

export function estimateAssetBytes(dataUrl: string): number {
  return estimateDataUrlBytes(dataUrl)
}
