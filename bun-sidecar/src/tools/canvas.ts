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
import { documentReceipt } from "./tool-receipt";
import { PathPolicy } from "../kernel/path-policy";
import { canvasCommandBroker, type CanvasCommandReply } from "./canvas-broker";
import { runCanvasHeadless } from "../canvas/headless";
import { requestUserAnswer } from "./ask-user";
import {
  confirmFastMode,
  confirmSkipStages,
  guardedSkipStages,
  hasOperation,
  hasResearchInCall,
  operationRecords,
  researchGateFailure,
  researchSourceFailure,
  sanitizeSkipOperations,
  skipReason,
  wantsFastMode,
  type RunbookSnapshot,
} from "./runbook-gates";
import { attachExperienceMemories, loadExperienceMemoriesOnce } from "./experience-memories";
import { loadMaterialImage } from "./material";
import {
  acknowledgeMaterialResearch,
  pendingMaterialResearch,
} from "./material-research-ledger";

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
  /** 读取会话实时权限档位（capability_get 用来判断写入是否需要审批）。 */
  getPermissionMode?: () => string;
  /** 会话实时消息（object_search 的 kind=conversation 检索早期对话）。 */
  getSessionMessages?: () => unknown[];
  /** 完整分支时间线（含压缩前历史，由 sessionManager 分支 entries 转换）。 */
  getSessionTimeline?: () => unknown[];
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

function text(value: unknown, details?: unknown): MaxmaToolResult {
  // 紧凑 JSON：缩进对模型没有收益，却让每次回执多付一倍上下文。
  return {
    content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
    ...(details === undefined ? {} : { details }),
  };
}

function failure(message: string): MaxmaToolResult {
  return text({ ok: false, error: message });
}

function replyOrThrow(reply: CanvasCommandReply): unknown {
  if (!reply.ok) throw new Error(reply.error || "画布命令失败");
  return reply.result;
}

async function canvasCommandRaw(
  context: CanvasToolContext,
  action: "read" | "apply" | "export",
  args: Record<string, unknown>,
  timeoutMs?: number,
): Promise<unknown> {
  if (canvasCommandBroker.panelAbsent(context.sessionId)) {
    const headless = await runCanvasHeadless(context, action, args);
    if (!headless.ok) throw new Error(headless.error);
    return headless.result;
  }
  return replyOrThrow(await canvasCommandBroker.request(
    context.sessionId,
    action,
    args,
    context.sendEvent,
    timeoutMs,
  ));
}

/** 把材料研究结果自动落进画布 runbook；只同步一次，不增加新的面板入口。 */
async function syncMaterialResearch(context: CanvasToolContext): Promise<void> {
  const operation = pendingMaterialResearch(context.sessionId, "canvas");
  if (!operation) return;
  await canvasCommandRaw(context, "apply", { operations: [operation] });
  acknowledgeMaterialResearch(context.sessionId, "canvas", operation);
}

async function canvasCommand(
  context: CanvasToolContext,
  action: "read" | "apply" | "export",
  args: Record<string, unknown>,
  timeoutMs?: number,
): Promise<unknown> {
  await syncMaterialResearch(context);
  return canvasCommandRaw(context, action, args, timeoutMs);
}

/** 供统一运行时入口与 LLM 工具共用同一份画布命令执行体。 */
export { canvasCommand as runCanvasCommand };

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

function attachImages(operations: unknown, context: CanvasToolContext): Record<string, unknown>[] {
  if (!Array.isArray(operations)) throw new Error("operations 必须是数组");
  return operations.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`operations[${index}] 必须是对象`);
    }
    const operation = { ...(raw as Record<string, unknown>) };
    if (operation.op !== "add_image") return operation;
    const materialId = typeof operation.materialId === "string" ? operation.materialId.trim() : "";
    if (materialId) {
      const image = loadMaterialImage(context.sessionId, materialId);
      operation.dataUrl = image.dataUrl;
      operation.fileName = image.title;
      operation.materialId = materialId;
      return operation;
    }
    const imagePath = operation.imagePath;
    if (typeof imagePath !== "string" || !imagePath.trim()) {
      throw new Error(`operations[${index}] add_image 需要 imagePath 或 materialId`);
    }
    const { dataUrl, fileName } = readImageDataUrl(imagePath.trim(), context.cwd, context.pathPolicy);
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
      "改前先读画布尺寸、背景、元素 id/坐标/文字与选区，不要猜 id。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    approval: "read",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        const result = await canvasCommand(context, "read", params);
        const memories = await loadExperienceMemoriesOnce(context.sessionId, "canvas");
        return text(attachExperienceMemories({ ok: true, project: result }, memories), documentReceipt(context.sessionId, "canvas", result, _toolCallId));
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
      "原子批量编辑画布并留一条撤销：rename、artboard、add_text、add_shape、add_image（materialId 或 imagePath）、update、remove、group 等，见技能 canvas。",
    parameters: {
      type: "object",
      properties: {
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 60,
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
        await syncMaterialResearch(context);
        const rawOperations = operationRecords(params.operations);
        const wantsApproval = hasOperation(rawOperations, "approve_outline");
        const skipStages = guardedSkipStages(rawOperations);
        const fastMode = wantsFastMode(rawOperations);
        const writesOutline = hasOperation(rawOperations, "set_outline");
        const addsResearch = hasOperation(rawOperations, "add_research");

        const sourceFailure = addsResearch ? researchSourceFailure(context, rawOperations) : null;
        if (sourceFailure) return failure(sourceFailure);

        let runbook: RunbookSnapshot | undefined;
        if (wantsApproval || skipStages.length > 0 || fastMode || writesOutline) {
          const read = await canvasCommandRaw(context, "read", {}) as { runbook?: RunbookSnapshot };
          runbook = read.runbook;
        }

        if (writesOutline) {
          const blocked = researchGateFailure(runbook, { hasResearchInCall: hasResearchInCall(rawOperations) });
          if (blocked) return failure(blocked);
        }

        if (wantsApproval) {
          if (!runbook) return failure("当前画布没有工作流状态，无法确认方案");
          const plan = Array.isArray(runbook.plan) ? runbook.plan as Array<Record<string, unknown>> : [];
          if (plan.length === 0) return failure("还没有方案：先用 canvas_apply set_outline 写入构图要点");
          const researchBlocked = researchGateFailure(runbook, { hasResearchInCall: false });
          if (researchBlocked) return failure(researchBlocked);
          const lines = plan.slice(0, 20).map((item, index) => {
            const title = typeof item.title === "string" ? item.title : "";
            const point = item.point ? ` — ${String(item.point)}` : "";
            const layout = item.layout ? ` [${String(item.layout)}]` : "";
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

        let approvedSkips: string[] = [];
        if (skipStages.length > 0) {
          const confirmed = await confirmSkipStages({
            sessionId: context.sessionId,
            toolName: "canvas_apply",
            stages: skipStages,
            reason: skipReason(rawOperations),
            sendEvent: context.sendEvent,
          });
          if (!confirmed) {
            return failure(
              "跳过未获用户确认：先把该阶段做完（研究用 web_search/web_fetch + add_research；方案用 set_outline + approve_outline），" +
              "或让用户明确同意跳过。",
            );
          }
          approvedSkips = skipStages;
        }

        if (fastMode) {
          const confirmed = await confirmFastMode({
            sessionId: context.sessionId,
            toolName: "canvas_apply",
            sendEvent: context.sendEvent,
          });
          if (!confirmed) {
            return failure("快速模式未获用户确认：按引导模式推进（对齐 → 研究 → 方案 → 制作 → 核对），或继续问用户。");
          }
        }

        const operations = sanitizeSkipOperations(
          attachImages(params.operations, context),
          approvedSkips,
        );
        const result = await canvasCommandRaw(context, "apply", { operations }) as {
          changed?: boolean;
          selectedId?: string | null;
          addedIds?: string[];
          messages?: string[];
          summary?: unknown;
          project?: unknown;
        };
        const receipt = documentReceipt(context.sessionId, "canvas", result, _toolCallId);
        delete result.project;
        return text({
          ok: true,
          ...result,
          hint: "画布已经更新；研究材料已自动写入 runbook。图片继续直接使用 runbook.researchMaterialIds / material_research 返回的 materialId；需要视觉确认时调用 canvas_export 查看导出图。",
        }, receipt);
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
      "导出画板 PNG 供视觉检查。",
    parameters: {
      type: "object",
      properties: {
        imagePath: { type: "string", description: "导出路径" },
        toChat: { type: "boolean", description: "放进对话输入框，默认 false" },
        includePreview: { type: "boolean", description: "返回预览图给模型，默认 true" },
      },
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        const result = await canvasCommand(context, "export", { toChat: params.toChat === true }) as {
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
        return { content: blocks, details: { path: written, width: result.width, height: result.height, ...documentReceipt(context.sessionId, "canvas", result, _toolCallId) } };
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}
