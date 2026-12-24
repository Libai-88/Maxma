/**
 * designCanvasExport — 画布的三种「出去」动作：下载 PNG、下载 SVG、发到对话。
 *
 * 从 DesignCanvasPane 抽出：三个动作共享同一套 busy / notice 反馈与同一个
 * 「取当前 stage 的 PNG」入口，拆掉任何一个都会让 setBusy 在两个文件之间往返。
 *
 * 不接管 UI 状态：busy 与 notice 由调用方持有，这里只负责产出与副作用
 * （触发下载、派发 add-image-ref 事件），并把失败翻译成一句可读提示。
 */
import type { DesignProject } from '@/types/designCanvas'
import { saveImageToLibrary } from '@/lib/assetActions'
import { exportDesignSvg } from './canvasSvg'
import { loadDesignAsset } from './designCanvasStorage'
import { safeFileName } from './designCanvasHelpers'

export interface CanvasExportDeps {
  /** 当前项目的读取函数（导出时项目可能已更新，不能捕获旧快照）。 */
  getProject: () => DesignProject | null
  /** 取当前 stage 的 PNG data URL；未就绪时抛错。 */
  buildPngDataUrl: () => Promise<string>
  sessionId: string | undefined
  /** 忙碌指示：三个动作都对同一处 UI 生效。 */
  setBusy: (busy: boolean) => void
  /** 一行提示：成功与失败都走这里。 */
  setNotice: (message: string) => void
}

/** 触发浏览器下载：同一个 helper 覆盖 PNG（data URL）与 SVG（blob URL）。 */
function triggerDownload(href: string, filename: string): void {
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  link.click()
}

/**
 * 把项目里用到的图片资源取出来给 SVG 导出用。
 *
 * SVG 是自包含的：`<image href>` 必须是 data URL，所以导出前要把 IndexedDB 里的
 * 素材逐个读出来。读不到的（已被清理）跳过，导出的 SVG 里会退化成占位框。
 */
async function collectAssets(project: DesignProject) {
  const assets = new Map<string, NonNullable<Awaited<ReturnType<typeof loadDesignAsset>>>>()
  await Promise.all(project.elements
    .filter((element) => element.type === 'image')
    .map(async (element) => {
      const asset = await loadDesignAsset(element.assetId)
      if (asset) assets.set(element.assetId, asset)
    }))
  return [...assets.values()]
}

/** 下载 PNG（舞台位图）。 */
export async function exportCanvasPng(deps: CanvasExportDeps): Promise<void> {
  deps.setBusy(true)
  try {
    const dataUrl = await deps.buildPngDataUrl()
    const name = safeFileName(deps.getProject()?.name ?? '设计画布')
    triggerDownload(dataUrl, `${name}.png`)
    deps.setNotice('已导出 PNG')
  } catch (error) {
    deps.setNotice(error instanceof Error ? error.message : '导出失败')
  } finally {
    deps.setBusy(false)
  }
}

/** 下载 SVG（矢量可编辑，图片内联为 data URL）。 */
export async function exportCanvasSvg(deps: CanvasExportDeps): Promise<void> {
  const project = deps.getProject()
  if (!project) return
  deps.setBusy(true)
  try {
    const assets = await collectAssets(project)
    const svg = exportDesignSvg(project, assets)
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
    try {
      triggerDownload(url, `${safeFileName(project.name)}.svg`)
    } finally {
      URL.revokeObjectURL(url)
    }
    deps.setNotice('已导出 SVG（文本与矢量元素可继续编辑）')
  } catch (error) {
    deps.setNotice(error instanceof Error ? error.message : 'SVG 导出失败')
  } finally {
    deps.setBusy(false)
  }
}

/**
 * 发到对话输入框：派发 `maxma:add-image-ref`，由 ChatInput 接管后续上传。
 *
 * 注意这里**不**自动发送——用户仍要按发送键。导出到对话是「准备好素材」，
 * 不是「替用户说话」。
 */
export async function sendCanvasToChat(deps: CanvasExportDeps): Promise<void> {
  deps.setBusy(true)
  try {
    const dataUrl = await deps.buildPngDataUrl()
    window.dispatchEvent(new CustomEvent('maxma:add-image-ref', {
      detail: {
        dataUrl,
        label: `${safeFileName(deps.getProject()?.name ?? '设计画布')}.png`,
        sessionId: deps.sessionId,
      },
    }))
    deps.setNotice('已发到对话输入框')
  } catch (error) {
    deps.setNotice(error instanceof Error ? error.message : '发送失败')
  } finally {
    deps.setBusy(false)
  }
}

/** 把当前画板 PNG 存入统一素材库，之后可发送到演示或再次使用。 */
export async function saveCanvasToLibrary(deps: CanvasExportDeps): Promise<void> {
  deps.setBusy(true)
  try {
    const dataUrl = await deps.buildPngDataUrl()
    const projectName = deps.getProject()?.name ?? '设计画布'
    await saveImageToLibrary(dataUrl, {
      name: `${safeFileName(projectName)}.png`,
      sourceKind: 'canvas',
      sourceLabel: `画布 · ${projectName}`,
    })
    deps.setNotice('已收藏到资料库（跨会话可用）')
  } catch (error) {
    deps.setNotice(error instanceof Error ? error.message : '收藏到资料失败')
  } finally {
    deps.setBusy(false)
  }
}
