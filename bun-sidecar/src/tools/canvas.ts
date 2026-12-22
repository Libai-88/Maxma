/**
 * 设计画布的 Agent 工具：读状态 / 批量构图 / 导出。
 *
 * 工具本体不直接碰 React 或 IndexedDB——它把命令广播给当前会话的真实渲染端，
 * 由 DesignCanvasPane 的控制器执行；这样 Agent 改的就是用户眼前那张画布，
 * 撤销栈、图层、属性面板与导出结果天然一致。
 */
import fs from "node:fs";
import path from "node:path";

import type { MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";
import { PathPolicy } from "../kernel/path-policy";
import { canvasCommandBroker, type CanvasCommandReply } from "./canvas-broker";
import { requestUserAnswer } from "./ask-user";
import { attachExperienceMemories, loadExperienceMemoriesOnce } from "./experience-memories";

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_INLINE_IMAGE_CHARS = 5_000_000;

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export interface CanvasToolContext {
  sessionId: string;
  cwd?: string;
  pathPolicy?: PathPolicy;
  sendEvent: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void;
}

function checkCanvasPath(
  rawPath: string,
  cwd: string | undefined,
  intent: "read" | "write",
  policy: PathPolicy | undefined,
): string {
  const base = cwd || process.cwd();
  const checker = policy ?? new PathPolicy({ cwd: base, roots: [base] });
  const decision = checker.check(rawPath, intent);
  if (!decision.allowed) {
    throw new Error(
      `画布路径被拒绝（${decision.code ?? "PATH_OUTSIDE_ROOT"}）：${decision.reason ?? "路径不在授权工作区内"}`,
    );
  }
  return decision.resolved ?? (path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(base, rawPath));
}

function text(value: unknown): MaxmaToolResult {
  return {
    content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
  };
}

function failure(message: string): MaxmaToolResult {
  return text({ ok: false, error: message });
}

function replyOrThrow(reply: CanvasCommandReply): unknown {
  if (!reply.ok) throw new Error(reply.error || "画布命令失败");
  return reply.result;
}

function readImageDataUrl(
  imagePath: string,
  cwd?: string,
  policy?: PathPolicy,
): { dataUrl: string; fileName: string } {
  const resolved = checkCanvasPath(imagePath, cwd, "read", policy);
  const ext = path.extname(resolved).toLowerCase();
  const mime = IMAGE_MIME[ext];
  if (!mime) throw new Error(`不支持的图片格式 ${ext || "(无扩展名)"}；请用 png/jpg/jpeg/webp/gif`);
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw new Error(`不是文件：${resolved}`);
  if (stat.size > MAX_IMAGE_BYTES) throw new Error(`图片超过 20 MB：${resolved}`);
  const bytes = fs.readFileSync(resolved);
  return {
    dataUrl: `data:${mime};base64,${bytes.toString("base64")}`,
    fileName: path.basename(resolved),
  };
}

function attachImages(operations: unknown, cwd?: string, policy?: PathPolicy): Record<string, unknown>[] {
  if (!Array.isArray(operations)) throw new Error("operations 必须是数组");
  return operations.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`operations[${index}] 必须是对象`);
    }
    const operation = { ...(raw as Record<string, unknown>) };
    if (operation.op !== "add_image") return operation;
    const imagePath = operation.imagePath;
    if (typeof imagePath !== "string" || !imagePath.trim()) {
      throw new Error(`operations[${index}] add_image 需要 imagePath`);
    }
    const { dataUrl, fileName } = readImageDataUrl(imagePath.trim(), cwd, policy);
    operation.dataUrl = dataUrl;
    operation.fileName = fileName;
    delete operation.imagePath;
    return operation;
  });
}

function safeExportName(name: unknown): string {
  const cleaned = typeof name === "string"
    ? name.replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "")
    : "";
  return (cleaned || "设计画布").slice(0, 80);
}

function writeExport(dataUrl: unknown, targetPath: string): string {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;base64,")) {
    throw new Error("画布没有返回 PNG 数据");
  }
  const bytes = Buffer.from(dataUrl.slice("data:image/png;base64,".length), "base64");
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, bytes);
  return targetPath;
}

function parseArgs(params: Record<string, unknown>): Record<string, unknown> {
  return params && typeof params === "object" && !Array.isArray(params) ? params : {};
}

export function canvasReadTool(context: CanvasToolContext): MaxmaToolDescriptor {
  return {
    name: "canvas_read",
    label: "读取设计画布",
    description:
      "读取当前设计画布：画板尺寸/背景、元素 id/类型/坐标/文字与颜色、当前选区。改画布前先调用，不要猜 id 或坐标。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    approval: "read",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        const result = replyOrThrow(await canvasCommandBroker.request(
          context.sessionId,
          "read",
          params,
          context.sendEvent,
        ));
        const memories = await loadExperienceMemoriesOnce(context.sessionId, "canvas");
        return text(attachExperienceMemories({ ok: true, project: result }, memories));
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export function canvasApplyTool(context: CanvasToolContext): MaxmaToolDescriptor {
  return {
    name: "canvas_apply",
    label: "编辑设计画布",
    description:
      "编辑当前设计画布（海报/封面/配图）：operations 原子执行并留一条撤销。" +
      "操作：rename、preset、artboard、add_text、add_shape、add_image、update、remove、duplicate、reorder、group/ungroup、align/distribute、clear；细节见技能 canvas。",
    parameters: {
      type: "object",
      properties: {
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 60,
          description: "按顺序执行的操作列表；完整构图应合并为一次调用。",
          items: { type: "object", required: ["op"], additionalProperties: true },
        },
      },
      required: ["operations"],
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        const rawOperations = Array.isArray(params.operations) ? params.operations : [];
        const wantsApproval = rawOperations.some((item) => (
          item && typeof item === "object" && !Array.isArray(item)
          && (item as { op?: unknown }).op === "approve_outline"
        ));
        if (wantsApproval) {
          const read = replyOrThrow(await canvasCommandBroker.request(
            context.sessionId,
            "read",
            {},
            context.sendEvent,
          )) as {
            runbook?: {
              plan?: Array<{ title?: string; point?: string; layout?: string }>;
              researchCount?: number;
              skipped?: string[];
            };
          };
          const runbook = read.runbook;
          if (!runbook) return failure("当前画布没有工作流状态，无法确认方案");
          const plan = Array.isArray(runbook.plan) ? runbook.plan : [];
          if (plan.length === 0) return failure("还没有方案：先用 canvas_apply set_outline 写入构图要点");
          const skipped = Array.isArray(runbook.skipped) ? runbook.skipped : [];
          if ((runbook.researchCount ?? 0) === 0 && !skipped.includes("research")) {
            return failure("还没有记录研究：先用 web_search/web_fetch 查参考并 add_research；或 skip_stage stages=[\"research\"]");
          }
          const lines = plan.slice(0, 20).map((item, index) => {
            const title = item.title ?? "";
            const point = item.point ? ` — ${item.point}` : "";
            const layout = item.layout ? ` [${item.layout}]` : "";
            return `${index + 1}. ${title}${point}${layout}`;
          });
          const answer = await requestUserAnswer({
            sessionId: context.sessionId,
            toolName: "canvas_apply",
            question: `按这个方案开始制作吗？\n${lines.join("\n")}`,
            mode: "single_choice",
            options: ["按方案开始制作", "先调整方案"],
            sendEvent: context.sendEvent,
          });
          if (answer !== "按方案开始制作") {
            return failure(`方案尚未确认。按用户意见修改 set_outline 后重新 approve_outline。`);
          }
        }
        const operations = attachImages(params.operations, context.cwd, context.pathPolicy);
        const result = replyOrThrow(await canvasCommandBroker.request(
          context.sessionId,
          "apply",
          { operations },
          context.sendEvent,
        )) as {
          changed?: boolean;
          selectedId?: string | null;
          addedIds?: string[];
          messages?: string[];
          summary?: unknown;
          project?: unknown;
        };
        delete result.project;
        return text({
          ok: true,
          ...result,
          hint: "画布已经更新；需要视觉确认时调用 canvas_export 查看导出图，不要只说“已完成”。",
        });
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export function canvasExportTool(context: CanvasToolContext): MaxmaToolDescriptor {
  return {
    name: "canvas_export",
    label: "导出设计画布",
    description:
      "按画板尺寸导出 PNG（默认写到 canvas-exports/）并把图片返回给你做视觉检查；" +
      "imagePath 可指定路径，toChat=true 放进对话输入框。",
    parameters: {
      type: "object",
      properties: {
        imagePath: { type: "string", description: "可选：导出 PNG 的绝对路径或相对工作区路径" },
        toChat: { type: "boolean", description: "是否把 PNG 放进当前会话输入框（默认 false）" },
        includePreview: { type: "boolean", description: "是否把 PNG 返回给模型查看（默认 true）" },
      },
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        const result = replyOrThrow(await canvasCommandBroker.request(
          context.sessionId,
          "export",
          { toChat: params.toChat === true },
          context.sendEvent,
        )) as {
          name?: string;
          width?: number;
          height?: number;
          elementCount?: number;
          dataUrl?: string;
          queuedForChat?: boolean;
        };
        const name = safeExportName(result.name?.replace(/\.png$/i, ""));
        const base = context.cwd || process.cwd();
        const requested = typeof params.imagePath === "string" && params.imagePath.trim()
          ? params.imagePath.trim()
          : path.join("canvas-exports", `${name}.png`);
        const target = checkCanvasPath(requested, base, "write", context.pathPolicy);
        const written = writeExport(result.dataUrl, target);

        const blocks: MaxmaToolResult["content"] = [{
          type: "text",
          text: JSON.stringify({
            ok: true,
            name: `${name}.png`,
            width: result.width,
            height: result.height,
            elementCount: result.elementCount,
            path: written,
            queuedForChat: result.queuedForChat === true,
          }, null, 2),
        }];
        const dataUrl = result.dataUrl ?? "";
        if (params.includePreview !== false && dataUrl.length <= MAX_INLINE_IMAGE_CHARS) {
          blocks.push({
            type: "image",
            data: dataUrl.slice(dataUrl.indexOf(",") + 1),
            mimeType: "image/png",
          });
        }
        return { content: blocks, details: { path: written, width: result.width, height: result.height } };
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}
