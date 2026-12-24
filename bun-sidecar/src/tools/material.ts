/**
 * 会话材料库工具：把要跨面板复用的图片与文字存下来，用 materialId 引用。
 *
 * 演示文稿与设计画布是两个面板，但常常互为素材来源（画布导出的示意图进幻灯片、
 * 幻灯片要用的插图也给画布）。材料存在会话快照库（`store/agent-store.ts`）里，
 * 图片一次存好、两边都按 `materialId` 取，不用反复传路径或让模型搬运 base64。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import type { MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";
import { PathPolicy } from "../kernel/path-policy";
import {
  addMaterial,
  getMaterial,
  listMaterials,
  type MaterialKind,
  type MaterialRow,
} from "../store/agent-store";
import { materialReceipt } from "./tool-receipt";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
/** material_get 回给模型的正文上限：够看要点，又不至于一次吃掉整段上下文。 */
const MATERIAL_GET_MAX_CHARS = 4_000;

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export interface MaterialToolContext {
  sessionId: string;
  cwd?: string;
  pathPolicy?: PathPolicy;
}

function text(value: unknown, details?: unknown): MaxmaToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }], ...(details === undefined ? {} : { details }) };
}

function failure(message: string): MaxmaToolResult {
  return text({ ok: false, error: message });
}

function parseArgs(params: Record<string, unknown>): Record<string, unknown> {
  return params && typeof params === "object" && !Array.isArray(params) ? params : {};
}

function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function resolveReadPath(rawPath: string, cwd?: string, policy?: PathPolicy): string {
  const base = cwd || process.cwd();
  const checker = policy ?? new PathPolicy({ cwd: base, roots: [base] });
  const decision = checker.check(rawPath, "read");
  if (!decision.allowed) {
    throw new Error(`材料路径被拒绝（${decision.code ?? "PATH_OUTSIDE_ROOT"}）：${decision.reason ?? "路径不在授权工作区内"}`);
  }
  return decision.resolved ?? (path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(base, rawPath));
}

/** 读工作区图片成 data URL（与演示/画布插入图片同一形态）。 */
function readImage(resolved: string): { dataUrl: string; fileName: string } {
  const ext = path.extname(resolved).toLowerCase();
  const mime = IMAGE_MIME[ext];
  if (!mime) throw new Error(`不支持的图片格式 ${ext || "(无扩展名)"}；请用 png/jpg/jpeg/webp/gif`);
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw new Error(`不是文件：${resolved}`);
  if (stat.size > MAX_IMAGE_BYTES) throw new Error(`图片超过 5 MB：${resolved}`);
  return {
    dataUrl: `data:${mime};base64,${fs.readFileSync(resolved).toString("base64")}`,
    fileName: path.basename(resolved),
  };
}

/** 读工作区文本文件；二进制文件明确报错，不悄悄存进一堆乱码。 */
function readTextFile(resolved: string): string {
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw new Error(`不是文件：${resolved}`);
  if (stat.size > MAX_TEXT_FILE_BYTES) throw new Error(`文本文件超过 2 MB：${resolved}（先截取要用的段落再用 text 保存）`);
  const bytes = fs.readFileSync(resolved);
  if (bytes.includes(0)) {
    throw new Error(`看起来是二进制文件，不是文本：${resolved}（图片请存为图片材料，PDF/Office 用 read_office_file / doc_read 读）`);
  }
  const content = bytes.toString("utf8").replace(/\r\n/g, "\n");
  if (!content.trim()) throw new Error(`文件是空的：${resolved}`);
  return content;
}

function firstLine(value: string): string {
  const line = value.split("\n").find((item) => item.trim()) ?? "";
  return line.trim().slice(0, 60);
}

function indexOf(row: MaterialRow): Record<string, unknown> {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    ...(row.summary ? { summary: row.summary } : {}),
    ...(row.source ? { source: row.source } : {}),
    bytes: row.bytes,
    createdAt: row.createdAt,
  };
}

const MATERIAL_ID_NOTE =
  "图片用 materialId 引用：deck_apply（add_slide.image / add_image / set_image）、画布 canvas_apply 的 add_image 都接受 materialId，不必再传路径；文字材料用 material_get 读正文。";

/**
 * 按 materialId 取图片材料（演示/画布插入图片时调用）。
 * 只认当前会话的材料，找不到或不是图片时给明确原因。
 */
export function loadMaterialImage(sessionId: string, materialId: string): { dataUrl: string; title: string } {
  const material = getMaterial(materialId, sessionId);
  if (!material) throw new Error(`材料不存在或不属于当前会话：${materialId}（先用 material_list 看清单）`);
  if (material.kind !== "image") throw new Error(`材料 ${materialId} 是文字材料，不能当图片用`);
  if (!material.content.startsWith("data:image/")) throw new Error(`材料 ${materialId} 的图片数据已损坏`);
  return { dataUrl: material.content, title: material.title };
}

export function materialAddTool(context: MaterialToolContext): MaxmaToolDescriptor {
  return {
    name: "material_add",
    label: "保存材料",
    description:
      "把图片或文字存进本会话材料库：path 读工作区文件，text 存文字，返回 materialId。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "工作区文件路径" },
        text: { type: "string", description: "文字内容，与 path 二选一" },
        title: { type: "string" },
        summary: { type: "string", description: "用途摘要" },
        source: { type: "string", description: "URL、路径或“用户提供”" },
      },
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        const pathInput = clip(params.path, 1024);
        const textInput = typeof params.text === "string" ? params.text : "";

        let kind: MaterialKind;
        let content: string;
        let defaultTitle: string;
        let defaultSource = "";

        if (pathInput) {
          const resolved = resolveReadPath(pathInput, context.cwd, context.pathPolicy);
          const mime = IMAGE_MIME[path.extname(resolved).toLowerCase()];
          if (mime) {
            const image = readImage(resolved);
            kind = "image";
            content = image.dataUrl;
            defaultTitle = image.fileName;
            defaultSource = resolved;
          } else {
            kind = "text";
            content = readTextFile(resolved);
            defaultTitle = path.basename(resolved);
            defaultSource = resolved;
          }
        } else if (textInput.trim()) {
          kind = "text";
          content = textInput;
          defaultTitle = firstLine(textInput) || "文字材料";
        } else {
          throw new Error("material_add 需要 path（工作区文件）或 text（一段文字）");
        }

        const row = addMaterial({
          sessionId: context.sessionId,
          kind,
          title: clip(params.title, 160) || defaultTitle,
          summary: clip(params.summary, 400),
          source: clip(params.source, 500) || defaultSource,
          content,
        });
        return text({ ok: true, material: indexOf(row), note: MATERIAL_ID_NOTE }, materialReceipt([row]));
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export function materialListTool(context: MaterialToolContext): MaxmaToolDescriptor {
  return {
    name: "material_list",
    label: "列出材料",
    description: "列出本会话材料索引（id、kind、title、source 等），不含正文。",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["image", "text"] },
        limit: { type: "number", description: "条数（默认 20，上限 50）" },
      },
      additionalProperties: false,
    },
    approval: "read",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        const kind: MaterialKind | undefined = params.kind === "image" || params.kind === "text" ? params.kind : undefined;
        const limit = typeof params.limit === "number" && Number.isFinite(params.limit) ? params.limit : undefined;
        const rows = listMaterials(context.sessionId, {
          ...(kind ? { kind } : {}),
          ...(limit !== undefined ? { limit } : {}),
        });
        return text({
          ok: true,
          count: rows.length,
          materials: rows.map((row) => ({
            id: row.id,
            kind: row.kind,
            title: row.title,
            ...(row.summary ? { summary: row.summary } : {}),
            ...(row.source ? { source: row.source } : {}),
            bytes: row.bytes,
            createdAt: row.createdAt,
          })),
          ...(rows.length > 0 ? { note: MATERIAL_ID_NOTE } : {}),
        }, materialReceipt(rows));
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export function materialGetTool(context: MaterialToolContext): MaxmaToolDescriptor {
  return {
    name: "material_get",
    label: "读取材料",
    description: "按 id 读材料：文字回正文（过长截断）；图片只回元数据——图片用 materialId 在演示/画布里引用。",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "材料 id（来自 material_add / material_list）" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    approval: "read",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        const id = clip(params.id, 80);
        if (!id) throw new Error("缺少 id");
        const row = getMaterial(id, context.sessionId);
        if (!row) throw new Error(`材料不存在或不属于当前会话：${id}（先用 material_list 看清单）`);
        if (row.kind === "image") {
          return text({
            ok: true,
            material: {
              ...indexOf(row),
              note: "图片内容不发给模型（体积大）；在 deck_apply / canvas_apply 里用这个 materialId 引用。",
            },
          }, materialReceipt([row]));
        }
        const truncated = row.content.length > MATERIAL_GET_MAX_CHARS;
        return text({
          ok: true,
          material: {
            ...indexOf(row),
            content: truncated ? row.content.slice(0, MATERIAL_GET_MAX_CHARS) : row.content,
            ...(truncated ? { truncated: true, totalChars: row.content.length } : {}),
          },
        }, materialReceipt([row]));
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}
