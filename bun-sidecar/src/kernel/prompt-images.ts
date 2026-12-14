/**
 * kernel/prompt-images.ts — 把前端上传的图片路径转成 pi 原生 ImageContent。
 *
 * 前端只传 `local:<绝对路径>`（/api/upload 的返回值），不传 base64：避免
 * WebSocket 帧被大图撑爆，也避免图片数据在浏览器 → 后端 → sidecar 间复制两遍。
 * 真正读盘发生在 sidecar，与 pi 的 `PromptOptions.images` 同进程。
 *
 * 安全边界：只接受 `MAXMA_DATA_DIR/uploads` 下的文件。上传接口把用户图片
 * 复制到这里；前端即使伪造任意路径，也不能把系统里的其它文件塞进模型上下文。
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { maxmaDataRoot } from "./project-paths";

export interface PromptImage {
  type: "image";
  data: string;
  mimeType: string;
}

export interface PromptImageLoadResult {
  images: PromptImage[];
  errors: string[];
}

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** 单图与单轮总量上限；上传接口本身允许 20MB，但多模态请求不宜无限堆。 */
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_TOTAL_BYTES = 24 * 1024 * 1024;
const MAX_IMAGES = 8;

function stripLocalPrefix(raw: string): string {
  return raw.startsWith("local:") ? raw.slice("local:".length) : raw;
}

/** Windows 下大小写不敏感；比较前统一小写并去掉末尾分隔符。 */
function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * 读取图片并转 base64。
 *
 * @param rawPaths 前端传来的 `local:<path>` 或绝对路径
 * @param cwd 相对路径的兜底根（通常为会话 cwd）
 * @param uploadsRoot 可注入，便于单测；默认 `<MAXMA_DATA_DIR>/uploads`
 */
export function loadPromptImages(
  rawPaths: readonly unknown[],
  cwd?: string,
  uploadsRoot: string = path.join(maxmaDataRoot(), "uploads"),
): PromptImageLoadResult {
  const images: PromptImage[] = [];
  const errors: string[] = [];
  if (rawPaths.length === 0) return { images, errors };

  let rootReal: string;
  try {
    rootReal = fs.realpathSync(uploadsRoot);
  } catch {
    return { images, errors: [`图片上传目录不存在：${uploadsRoot}`] };
  }

  if (rawPaths.length > MAX_IMAGES) {
    errors.push(`一次最多发送 ${MAX_IMAGES} 张图片`);
    return { images, errors };
  }

  let totalBytes = 0;
  for (const raw of rawPaths) {
    if (typeof raw !== "string" || raw.trim().length === 0) continue;
    const rawPath = stripLocalPrefix(raw.trim());
    const candidate = path.isAbsolute(rawPath)
      ? rawPath
      : path.resolve(cwd || process.cwd(), rawPath);

    let real: string;
    try {
      real = fs.realpathSync(candidate);
    } catch {
      errors.push(`图片不存在或不可读：${rawPath}`);
      continue;
    }
    if (!isInside(rootReal, real)) {
      errors.push(`图片不在上传目录内，已拒绝：${rawPath}`);
      continue;
    }

    const mimeType = MIME_BY_EXT[path.extname(real).toLowerCase()];
    if (!mimeType) {
      errors.push(`不支持的图片格式：${path.basename(real)}（支持 png/jpg/jpeg/webp/gif）`);
      continue;
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(real);
    } catch {
      errors.push(`图片不可读：${rawPath}`);
      continue;
    }
    if (!stat.isFile()) {
      errors.push(`不是文件：${rawPath}`);
      continue;
    }
    if (stat.size > MAX_IMAGE_BYTES) {
      errors.push(`图片过大：${path.basename(real)}（上限 12MB）`);
      continue;
    }
    if (totalBytes + stat.size > MAX_TOTAL_BYTES) {
      errors.push("本轮图片总大小超过 24MB");
      break;
    }

    try {
      const data = fs.readFileSync(real).toString("base64");
      images.push({ type: "image", data, mimeType });
      totalBytes += stat.size;
    } catch {
      errors.push(`图片读取失败：${rawPath}`);
    }
  }

  return { images, errors };
}
