/**
 * 工作台演示文稿的 Agent 工具：创建 / 读取 / 增量修改 / 导入 / 导出。
 *
 * 与画布工具一样，工具不直接改 React 状态：把命令广播给当前会话的真实
 * DeckPane 执行，保证用户看到的页面、撤销栈与 Agent 操作天然一致。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import type { MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";
import { PathPolicy } from "../kernel/path-policy";
import { deckCommandBroker, type DeckCommandReply } from "./deck-broker";
import { requestUserAnswer } from "./ask-user";
import { attachExperienceMemories, loadExperienceMemoriesOnce } from "./experience-memories";
import { exportDeckToPptx } from "./deck-pptx";
import { importPptxToDeck } from "./deck-import";
// 模板清单由 scripts/gen-deck-templates.mjs 生成。用静态 import 而不是运行时读文件：
// sidecar 会被 bun 打成单个 server.js，运行时读同目录 JSON 在便携包里必然找不到。
import deckTemplateManifest from "./deck-templates.json";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export interface DeckToolContext {
  sessionId: string;
  cwd?: string;
  pathPolicy?: PathPolicy;
  sendEvent: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void;
}

function checkDeckPath(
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
      `演示路径被拒绝（${decision.code ?? "PATH_OUTSIDE_ROOT"}）：${decision.reason ?? "路径不在授权工作区内"}`,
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

function replyOrThrow(reply: DeckCommandReply): unknown {
  if (!reply.ok) throw new Error(reply.error || "演示命令失败");
  return reply.result;
}

function readImageDataUrl(
  imagePath: string,
  cwd?: string,
  policy?: PathPolicy,
): { dataUrl: string; fileName: string } {
  const resolved = checkDeckPath(imagePath, cwd, "read", policy);
  const ext = path.extname(resolved).toLowerCase();
  const mime = IMAGE_MIME[ext];
  if (!mime) throw new Error(`不支持的图片格式 ${ext || "(无扩展名)"}；请用 png/jpg/jpeg/webp/gif`);
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw new Error(`不是文件：${resolved}`);
  if (stat.size > MAX_IMAGE_BYTES) throw new Error(`图片超过 5 MB：${resolved}`);
  const bytes = fs.readFileSync(resolved);
  return {
    dataUrl: `data:${mime};base64,${bytes.toString("base64")}`,
    fileName: path.basename(resolved),
  };
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** 把操作里的 imagePath 转成 data URL；Agent 不需要自己拼 base64。 */
/** 把 imagePath 读成 data URL，返回可直接下发的图片种子（未给 imagePath 返回 null）。 */
function resolveSeedImage(value: unknown, cwd?: string, policy?: PathPolicy): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.imagePath !== "string" || !record.imagePath.trim()) return null;
  const { dataUrl, fileName } = readImageDataUrl(record.imagePath.trim(), cwd, policy);
  const next: Record<string, unknown> = {
    ...record,
    src: dataUrl,
    alt: typeof record.alt === "string" && record.alt.trim() ? record.alt : fileName,
  };
  delete next.imagePath;
  return next;
}

/** deck_create 的 slides 种子里的 image.imagePath 也解析成 data URL。 */
function attachSeedImages(seeds: unknown, cwd?: string, policy?: PathPolicy): unknown {
  if (!Array.isArray(seeds)) return seeds;
  return seeds.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
    const seed = { ...(raw as Record<string, unknown>) };
    if (seed.image) {
      const image = resolveSeedImage(seed.image, cwd, policy);
      if (image) seed.image = image;
    }
    return seed;
  });
}

function attachImages(operations: unknown, cwd?: string, policy?: PathPolicy): Record<string, unknown>[] {
  if (!Array.isArray(operations)) throw new Error("operations 必须是数组");
  return operations.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`operations[${index}] 必须是对象`);
    }
    const operation = { ...(raw as Record<string, unknown>) };
    if ((operation.op === "add_slide" || operation.op === "set_image") && operation.image) {
      const image = resolveSeedImage(operation.image, cwd, policy);
      if (image) return { ...operation, image };
    }
    if (operation.op === "add_image") {
      const imagePath = operation.imagePath;
      if (typeof imagePath !== "string" || !imagePath.trim()) {
        throw new Error(`operations[${index}] add_image 需要 imagePath`);
      }
      const { dataUrl, fileName } = readImageDataUrl(imagePath.trim(), cwd, policy);
      return {
        op: "add_element",
        ...(typeof operation.slideId === "string" ? { slideId: operation.slideId } : {}),
        element: {
          type: "image",
          src: dataUrl,
          alt: typeof operation.alt === "string" ? operation.alt : fileName,
          name: typeof operation.name === "string" ? operation.name : fileName,
          x: numberOr(operation.x, 88),
          y: numberOr(operation.y, 180),
          width: numberOr(operation.width, 520),
          height: numberOr(operation.height, 320),
          fit: operation.fit === "cover" ? "cover" : "contain",
        },
      };
    }
    if (operation.op === "add_element") {
      const element = operation.element;
      if (element && typeof element === "object" && !Array.isArray(element)) {
        const record = element as Record<string, unknown>;
        if (record.type === "image" && typeof record.imagePath === "string" && record.imagePath.trim()) {
          const { dataUrl, fileName } = readImageDataUrl(record.imagePath.trim(), cwd, policy);
          const next: Record<string, unknown> = { ...record, src: dataUrl, alt: typeof record.alt === "string" ? record.alt : fileName };
          delete next.imagePath;
          return { ...operation, element: next };
        }
      }
    }
    return operation;
  });
}

function safeExportName(name: unknown): string {
  const cleaned = typeof name === "string"
    ? name.replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "")
    : "";
  return (cleaned || "演示文稿").slice(0, 80);
}

function parseArgs(params: Record<string, unknown>): Record<string, unknown> {
  return params && typeof params === "object" && !Array.isArray(params) ? params : {};
}

const SLIDE_SEED_SCHEMA = {
  type: "object",
  additionalProperties: true,
  description:
    "单页种子，版式见技能 deck。字段：layout、title、subtitle、bullets、stats、table、chart、quote、attribution、image{imagePath}、notes。",
};

export function deckTemplatesTool(): MaxmaToolDescriptor {
  return {
    name: "deck_templates",
    label: "查看演示模板",
    description:
      "列出内置模板包（id、比例、页数与 pages：index/layout/name/role），用于 templateId 或 add_template_page。",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    approval: "read",
    async execute(): Promise<MaxmaToolResult> {
      return text({ ok: true, ...deckTemplateManifest });
    },
  };
}

export function deckCreateTool(context: DeckToolContext): MaxmaToolDescriptor {
  return {
    name: "deck_create",
    label: "新建演示文稿",
    description:
      "新建可编辑演示文稿（PPT）并打开演示面板。themeId=midnight|paper|forest|clay|ink；aspect=16:9|4:3；" +
      "templateId 来自 deck_templates 时铺开模板页；其余用 deck_apply。",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "演示标题" },
        subtitle: { type: "string", description: "副标题（可选）" },
        aspect: { type: "string", enum: ["16:9", "4:3"] },
        themeId: { type: "string", enum: ["midnight", "paper", "forest", "clay", "ink"] },
        templateId: {
          type: "string",
          description: "deck_templates 的模板包 ID",
        },
        slides: { type: "array", maxItems: 40, items: SLIDE_SEED_SCHEMA, description: "可选：初始页面" },
      },
      // 带 templateId 时标题可省略（用模板名兜底）。
      required: [],
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        const slides = attachSeedImages(params.slides, context.cwd, context.pathPolicy);
        const result = replyOrThrow(await deckCommandBroker.request(
          context.sessionId,
          "create",
          { ...params, ...(Array.isArray(slides) ? { slides } : {}) },
          context.sendEvent,
        )) as Record<string, unknown>;
        const deckId = typeof result.deckId === "string" ? result.deckId : undefined;
        const memories = await loadExperienceMemoriesOnce(context.sessionId, "deck", deckId);
        return text(attachExperienceMemories({
          ok: true,
          ...result,
          hint: "演示文稿已创建并显示在工作台。继续用 deck_apply add_slide 逐页添加内容。",
        }, memories));
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export function deckReadTool(context: DeckToolContext): MaxmaToolDescriptor {
  return {
    name: "deck_read",
    label: "读取演示文稿",
    description:
      "读取当前演示文稿：标题、revision、每页 slideId 与元素 ID/文字/坐标，附 designReview；改内容前先读。" +
      "visual=true 附最多 4 页渲染图（slides 为 1 起页码）。",
    parameters: {
      type: "object",
      properties: {
        visual: { type: "boolean" },
        slides: {
          type: "array",
          items: { type: "number" },
          maxItems: 6,
        },
      },
      additionalProperties: false,
    },
    approval: "read",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        const result = replyOrThrow(await deckCommandBroker.request(
          context.sessionId,
          "read",
          {},
          context.sendEvent,
        )) as Record<string, unknown>;
        const deckId = typeof result.deckId === "string" ? result.deckId : undefined;
        const memories = await loadExperienceMemoriesOnce(context.sessionId, "deck", deckId);
        if (params.visual !== true) return text(attachExperienceMemories({ ok: true, ...result }, memories));
        const slideCount = typeof result.slideCount === "number" ? result.slideCount : 0;
        const requested = Array.isArray(params.slides)
          ? params.slides
            .map((value) => Number(value) - 1)
            .filter((value) => Number.isInteger(value) && value >= 0 && value < slideCount)
          : [];
        const indexes = requested.length > 0
          ? [...new Set(requested)].slice(0, 4)
          : Array.from({ length: Math.min(4, slideCount) }, (_, index) => index);
        const rendered = replyOrThrow(await deckCommandBroker.request(
          context.sessionId,
          "render",
          { indexes, scale: 1.25 },
          context.sendEvent,
          45_000,
        )) as {
          slides?: Array<{ index?: number; slideId?: string; title?: string; dataUrl?: string }>;
          runbook?: unknown;
        };
        const images = (rendered.slides ?? [])
          .filter((slide) => typeof slide.dataUrl === "string" && slide.dataUrl.startsWith("data:image/png;base64,"));
        if (images.length === 0) {
          return text(attachExperienceMemories({ ok: true, ...result, visualWarning: "页面渲染未返回图片" }, memories));
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(attachExperienceMemories({
                ok: true,
                ...result,
                ...(rendered.runbook ? { runbook: rendered.runbook } : {}),
                renderedSlides: images.map((slide) => slide.index),
              }, memories)),
            },
            ...images.map((slide) => ({
              type: "image" as const,
              data: slide.dataUrl!.slice("data:image/png;base64,".length),
              mimeType: "image/png",
            })),
          ],
        };
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export function deckApplyTool(context: DeckToolContext): MaxmaToolDescriptor {
  return {
    name: "deck_apply",
    label: "编辑演示文稿",
    description:
      "增量编辑演示文稿（PPT）：operations 原子执行，结果含 designReview。" +
      "操作：add_slide、add_template_page、add_image、add_icon、add_table、update_slide、元素增删改、页面增删/移动/复制；细节见技能 deck。逐页一条 add_slide；改已有内容传 baseRevision。",
    parameters: {
      type: "object",
      properties: {
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 60,
          items: { type: "object", required: ["op"], additionalProperties: true },
          description: "操作列表；单页只放一条 add_slide。",
        },
        baseRevision: {
          type: "number",
          description: "编辑已有内容时传上次返回的 revision。",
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
          const snapshot = replyOrThrow(await deckCommandBroker.request(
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
          const runbook = snapshot.runbook;
          if (!runbook) {
            return failure("当前演示文稿没有工作流状态，无法确认大纲");
          }
          const plan = Array.isArray(runbook.plan) ? runbook.plan : [];
          if (plan.length === 0) {
            return failure("还没有逐页大纲：先 deck_apply set_outline 写入每页标题、结论与版式");
          }
          const skipped = Array.isArray(runbook.skipped) ? runbook.skipped : [];
          if ((runbook.researchCount ?? 0) === 0 && !skipped.includes("research")) {
            return failure(
              "还没有记录研究：先用 web_search/web_fetch 查同类案例与主题资料，再用 add_research 记录；" +
              "确实不需要研究时用 skip_stage stages=[\"research\"]",
            );
          }
          const lines = plan.slice(0, 24).map((item, index) => {
            const title = item.title ?? "";
            const point = item.point ? ` — ${item.point}` : "";
            const layout = item.layout ? ` [${item.layout}]` : "";
            return `${index + 1}. ${title}${point}${layout}`;
          });
          const answer = await requestUserAnswer({
            sessionId: context.sessionId,
            toolName: "deck_apply",
            question: `按这份逐页大纲开始制作吗？\n${lines.join("\n")}`,
            mode: "single_choice",
            options: ["按大纲开始制作", "先调整大纲"],
            sendEvent: context.sendEvent,
          });
          if (answer !== "按大纲开始制作") {
            const reason = answer === null ? "等待超时" : `用户选择：${Array.isArray(answer) ? answer.join("、") : answer}`;
            return failure(`大纲尚未确认（${reason}）。按用户意见修改 set_outline 后重新 approve_outline。`);
          }
        }
        const operations = attachImages(params.operations, context.cwd, context.pathPolicy);
        const result = replyOrThrow(await deckCommandBroker.request(
          context.sessionId,
          "apply",
          {
            operations,
            ...(typeof params.baseRevision === "number" && Number.isFinite(params.baseRevision)
              ? { baseRevision: params.baseRevision }
              : {}),
          },
          context.sendEvent,
        )) as Record<string, unknown>;
        return text({
          ok: true,
          ...result,
          hint: "演示文稿已更新；需要核对元素 ID 时调用 deck_read，导出时调用 deck_export。",
        });
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export function deckExportTool(context: DeckToolContext): MaxmaToolDescriptor {
  return {
    name: "deck_export",
    label: "导出演示文稿",
    description:
      "导出原生可编辑 .pptx（文本/形状/图片/表格/图表均为 PowerPoint 对象）。默认写到 deck-exports/<标题>.pptx；" +
      "outputPath 可指定。预检有阻断会失败并返回原因与 designReview。",
    parameters: {
      type: "object",
      properties: {
        outputPath: { type: "string", description: "输出 .pptx 路径" },
      },
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        const result = replyOrThrow(await deckCommandBroker.request(
          context.sessionId,
          "export",
          {},
          context.sendEvent,
        )) as {
          deck?: Record<string, unknown>;
          suggestedName?: string;
          preflight?: {
            blockers?: Array<{ code?: string; slideIndex?: number; message?: string }>;
            blockerCount?: number;
            warningCount?: number;
          };
          designReview?: unknown;
        };
        if (!result.deck) throw new Error("没有可导出的演示文稿");
        const blockers = Array.isArray(result.preflight?.blockers) ? result.preflight!.blockers! : [];
        if (blockers.length > 0) {
          const first = blockers[0]!;
          const reason = `第 ${(Number(first.slideIndex) || 0) + 1} 页 ${first.message || first.code || "预检阻断"}`;
          return text({
            ok: false,
            error: `导出前预检未通过（${result.preflight?.blockerCount ?? blockers.length} 项）：${reason}。修复后重试。`,
            blockers,
          });
        }
        const bytes = await exportDeckToPptx(result.deck);
        const base = context.cwd || process.cwd();
        const fileName = `${safeExportName(result.suggestedName ?? result.deck.title)}.pptx`;
        const requested = typeof params.outputPath === "string" && params.outputPath.trim()
          ? params.outputPath.trim()
          : path.join("deck-exports", fileName);
        const resolved = checkDeckPath(requested, base, "write", context.pathPolicy);
        const target = resolved.toLowerCase().endsWith(".pptx") ? resolved : `${resolved}.pptx`;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const temp = `${target}.tmp-${process.pid}-${Date.now()}`;
        fs.writeFileSync(temp, bytes);
        try {
          fs.renameSync(temp, target);
        } catch (error) {
          try { fs.rmSync(temp, { force: true }) } catch { /* ignore */ }
          throw error;
        }
        return text({
          ok: true,
          path: target,
          filename: path.basename(target),
          bytes: bytes.length,
          slides: Array.isArray(result.deck.slides) ? result.deck.slides.length : 0,
          ...(result.preflight?.warningCount ? { warnings: result.preflight.warningCount } : {}),
          ...(result.designReview ? { designReview: result.designReview } : {}),
        });
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export function deckImportTool(context: DeckToolContext): MaxmaToolDescriptor {
  return {
    name: "deck_import",
    label: "导入演示文稿",
    description:
      "读取工作区内的 .pptx 并导入为可编辑演示文稿（文本框、形状、图片、表格）；复杂对象列入 warnings，原文件不变。",
    parameters: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "要导入的 .pptx 路径" },
      },
      required: ["filePath"],
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        if (typeof params.filePath !== "string" || !params.filePath.trim()) {
          throw new Error("缺少 filePath");
        }
        const resolved = checkDeckPath(params.filePath.trim(), context.cwd, "read", context.pathPolicy);
        if (!resolved.toLowerCase().endsWith(".pptx")) throw new Error("只支持导入 .pptx 文件");
        const stat = fs.statSync(resolved);
        if (!stat.isFile()) throw new Error(`不是文件：${resolved}`);
        if (stat.size > 20 * 1024 * 1024) throw new Error("PPTX 超过 20 MB 限制");
        const imported = importPptxToDeck(fs.readFileSync(resolved), path.basename(resolved));
        const result = replyOrThrow(await deckCommandBroker.request(
          context.sessionId,
          "import",
          { deck: imported.deck },
          context.sendEvent,
        )) as Record<string, unknown>;
        return text({
          ok: true,
          sourcePath: resolved,
          warnings: imported.warnings,
          stats: imported.stats,
          ...result,
        });
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}
