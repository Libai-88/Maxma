/**
 * kernel/at-files.ts — 把用户输入的 `@file` 展开成 pi 能直接读的上下文。
 *
 * pi CLI 的 `@file` 由参数处理器展开；但 RPC mode 明确不支持 `@file` 参数
 *（pi 的 main.js 会直接报错），所以 Maxma 必须在 sidecar 自己做一层受限展开：
 * - 只允许会话 cwd 与上传目录内的真实文件；
 * - 文本文件直接包成 `<file name="...">...</file>`；
 * - 图片走 pi 原生 ImageContent（`PromptOptions.images`）；
 * - 单个文件/总量有上限，失败只写错误标记，不中断整轮。
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { maxmaDataRoot } from "./project-paths";
import type { PromptImage } from "./prompt-images";

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const MAX_FILE_BYTES = 64 * 1024;
const MAX_TOTAL_TEXT_BYTES = 256 * 1024;
const MAX_FILES = 10;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 24 * 1024 * 1024;

export interface AtFileExpansion {
  text: string;
  images: PromptImage[];
  /** 展示给日志/调试的错误；文本里已带 `<file error="...">` 标记。 */
  errors: string[];
}

interface ExpandOptions {
  /** 本轮还可追加的图片数量（上传图片已占用的名额）。 */
  maxImages?: number;
  /** 可注入测试，默认读取 `<MAXMA_DATA_DIR>/uploads` 是否存在。 */
  uploadsRoot?: string;
}

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function stripBom(value: string): string {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

function errorMarker(name: string, message: string): string {
  return `<file name="${name}" error="${message.replaceAll('"', "&quot;")}"></file>`;
}

function realRoot(candidate: string): string | null {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return null;
  }
}

/** 只处理普通消息；斜杠命令的 args 不能被改写。 */
function isSlashCommand(text: string): boolean {
  return /^\/[a-z][\w-]*(\s|$)/i.test(text.trimStart());
}

/**
 * 展开消息里的 `@path` / `@"path with spaces"`。
 *
 * 只扫描 `__refs__` 之前的正文，避免把前端 refs JSON 里的 `@` 当文件。
 */
export function expandAtFiles(
  message: string,
  cwd: string,
  options: ExpandOptions = {},
): AtFileExpansion {
  const result: AtFileExpansion = { text: message, images: [], errors: [] };
  if (!message || isSlashCommand(message)) return result;

  const refsAt = message.indexOf("__refs__");
  const body = refsAt >= 0 ? message.slice(0, refsAt) : message;
  const suffix = refsAt >= 0 ? message.slice(refsAt) : "";
  if (!body.includes("@")) return result;

  const roots = [realRoot(cwd), realRoot(options.uploadsRoot ?? path.join(maxmaDataRoot(), "uploads"))]
    .filter((root): root is string => root !== null);
  if (roots.length === 0) {
    result.errors.push(`工作目录不可用：${cwd}`);
    return result;
  }

  const maxImages = Math.max(0, options.maxImages ?? 8);
  let fileCount = 0;
  let textBytes = 0;
  let imageBytes = 0;
  let imageCount = 0;

  // 前面必须是行首、空白或常见标点（中文冒号/逗号很常见）：避免把邮箱、
  // URL 路径里的 @ 当文件，同时别让「：@file」这种正常输入漏展开。
  const tokenRe = /(^|[\s([{（【「『:：,，;；、])@(?:"([^"]+)"|([^\s@]+))/gu;
  const expanded = body.replace(tokenRe, (whole, prefix: string, quoted: string | undefined, bare: string | undefined) => {
    // 裸路径后面常跟中文句号/逗号；它们是句子标点，不属于文件名。
    const token = (quoted ?? bare ?? "").trim().replace(/[，。；：、）】」』！？,.;:!?]+$/u, "");
    if (!token || token.includes("\n") || token.includes("\r")) return whole;

    if (fileCount >= MAX_FILES) {
      result.errors.push(`一次最多展开 ${MAX_FILES} 个 @ 文件`);
      return `${prefix}${errorMarker(token, "too many @files")}`;
    }

    const candidate = path.isAbsolute(token) ? token : path.resolve(cwd, token);
    let real: string;
    try {
      real = fs.realpathSync(candidate);
    } catch {
      result.errors.push(`@ 文件不存在：${token}`);
      return `${prefix}${errorMarker(token, "file not found")}`;
    }
    if (!roots.some((root) => isInside(root, real))) {
      result.errors.push(`@ 文件越界，已拒绝：${token}`);
      return `${prefix}${errorMarker(token, "outside allowed roots")}`;
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(real);
    } catch {
      result.errors.push(`@ 文件不可读：${token}`);
      return `${prefix}${errorMarker(token, "not readable")}`;
    }
    if (!stat.isFile()) {
      result.errors.push(`@ 路径不是文件：${token}`);
      return `${prefix}${errorMarker(token, "not a file")}`;
    }

    const ext = path.extname(real).toLowerCase();
    const mimeType = MIME_BY_EXT[ext];
    if (mimeType) {
      if (stat.size > MAX_IMAGE_BYTES) {
        result.errors.push(`@ 图片过大：${token}（上限 12MB）`);
        return `${prefix}${errorMarker(token, "image too large")}`;
      }
      if (imageCount >= maxImages) {
        result.errors.push(`@ 图片数量超过本轮上限：${token}`);
        return `${prefix}${errorMarker(token, "too many images")}`;
      }
      if (imageBytes + stat.size > MAX_TOTAL_IMAGE_BYTES) {
        result.errors.push(`@ 图片总量超过 24MB：${token}`);
        return `${prefix}${errorMarker(token, "images exceed total limit")}`;
      }
      try {
        const data = fs.readFileSync(real).toString("base64");
        result.images.push({ type: "image", data, mimeType });
        imageCount += 1;
        imageBytes += stat.size;
        fileCount += 1;
        return `${prefix}<file name="${real}" type="image"></file>\n`;
      } catch {
        result.errors.push(`@ 图片读取失败：${token}`);
        return `${prefix}${errorMarker(token, "image read failed")}`;
      }
    }

    if (stat.size > MAX_FILE_BYTES) {
      result.errors.push(`@ 文件过大：${token}（上限 64KB）`);
      return `${prefix}${errorMarker(token, "file too large")}`;
    }
    if (textBytes + stat.size > MAX_TOTAL_TEXT_BYTES) {
      result.errors.push(`@ 文本总量超过 256KB：${token}`);
      return `${prefix}${errorMarker(token, "text files exceed total limit")}`;
    }

    try {
      const content = stripBom(fs.readFileSync(real, "utf8"));
      if (content.includes("\u0000")) {
        result.errors.push(`@ 文件是二进制：${token}`);
        return `${prefix}${errorMarker(token, "binary file")}`;
      }
      textBytes += stat.size;
      fileCount += 1;
      return `${prefix}<file name="${real}">\n${content}\n</file>\n`;
    } catch {
      result.errors.push(`@ 文件读取失败：${token}`);
      return `${prefix}${errorMarker(token, "read failed")}`;
    }
  });

  result.text = expanded + suffix;
  return result;
}
