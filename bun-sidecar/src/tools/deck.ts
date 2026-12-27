/**
 * 工作台演示文稿的 Agent 工具：创建 / 读取 / 增量修改 / 导入 / 导出。
 *
 * 与画布工具一样，工具不直接改 React 状态：把命令广播给当前会话的真实
 * DeckPane 执行，保证用户看到的页面、撤销栈与 Agent 操作天然一致。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import type { MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";
import { documentReceipt } from "./tool-receipt";
import { PathPolicy } from "../kernel/path-policy";
import { deckCommandBroker, type DeckCommandAction } from "./deck-broker";
import { runDeckHeadless } from "../deck/headless";
import { deckComposeTools } from "./deck-compose";
import { loadMaterialImage } from "./material";
import {
  acknowledgeMaterialResearch,
  pendingMaterialResearch,
} from "./material-research-ledger";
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

/** 面板没接住的回执（等超时 / 面板没挂起来 / 发送就失败）。 */
const PANEL_ABSENT = /超时（\d+s）|未能在 6 秒内就绪|演示命令发送失败/;

/**
 * 演示命令的统一入口：先在面板上执行（用户看到的页面、撤销栈天然一致），
 * 面板不在线时改走无面板通路（同一份纯规则 + 会话快照），不再干等超时失败。
 */
async function deckCommandRaw(
  context: DeckToolContext,
  action: DeckCommandAction,
  args: Record<string, unknown>,
  timeoutMs?: number,
): Promise<unknown> {
  if (!deckCommandBroker.panelAbsent(context.sessionId)) {
    const reply = await deckCommandBroker.request(context.sessionId, action, args, context.sendEvent, timeoutMs);
    if (reply.ok) return reply.result;
    const error = reply.error || "演示命令失败";
    if (!PANEL_ABSENT.test(error)) throw new Error(error);
  }
  const fallback = await runDeckHeadless(context, action, args);
  if (fallback.ok) return fallback.result;
  throw new Error(fallback.error || "演示命令失败");
}

export function createDeckCompositionTools(context: DeckToolContext): MaxmaToolDescriptor[] {
  return deckComposeTools(context, (action, args, timeout) => deckCommandRaw(context, action, args, timeout));
}

/** 把材料研究结果自动落进演示 runbook；只同步一次，不打开额外工作台入口。 */
async function syncMaterialResearch(context: DeckToolContext): Promise<boolean> {
  const operation = pendingMaterialResearch(context.sessionId, "deck");
  if (!operation) return false;
  await deckCommandRaw(context, "apply", { operations: [operation] });
  acknowledgeMaterialResearch(context.sessionId, "deck", operation);
  return true;
}

async function deckCommand(
  context: DeckToolContext,
  action: DeckCommandAction,
  args: Record<string, unknown>,
  timeoutMs?: number,
): Promise<unknown> {
  // create 没有既有 runbook；其后的 read/apply/export/render/import 都先同步研究记录。
  if (action !== "create") await syncMaterialResearch(context);
  const result = await deckCommandRaw(context, action, args, timeoutMs);
  if (action === "create" && await syncMaterialResearch(context)) {
    // create 的原始回执早于研究同步，补读一次以返回最新 runbook 与 researchMaterialIds。
    return deckCommandRaw(context, "read", {});
  }
  return result;
}

/** 读当前文稿的工作流状态（闸门判断用；一次工具调用只读一次）。 */
async function readDeckRunbook(context: DeckToolContext): Promise<RunbookSnapshot | undefined> {
  const snapshot = await deckCommand(context, "read", {}) as { runbook?: RunbookSnapshot };
  return snapshot.runbook;
}

/** 摘要给模型看多少明细。 */
export type DeckDetailLevel = "outline" | "ids" | "full";

const DECK_DETAIL_LEVELS = new Set<string>(["outline", "ids", "full"]);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function clipText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/**
 * 演示摘要的投影：默认只回本次改动的页明细，其余页降成索引行。
 *
 * 一次 apply 的摘要原来把整份文档每页每个元素重发一遍（13 页实测约 29.5k 字符/次、累计 234k）；
 * 模型要明细时用 `deck_read` 指定层级再取，比每步都拖全文便宜得多。
 */
export function projectDeckSummary(
  summary: unknown,
  options?: { detail?: DeckDetailLevel; detailedSlideIds?: Iterable<string>; slideIndexes?: number[] },
): unknown {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return summary;
  const record = summary as Record<string, unknown>;
  const detail = options?.detail ?? "outline";
  const detailed = new Set(options?.detailedSlideIds ?? []);
  const only = options?.slideIndexes?.length ? new Set(options.slideIndexes) : null;
  const slides = (Array.isArray(record.slides) ? record.slides : []).filter((rawSlide) => {
    if (!only) return true;
    const index = asRecord(rawSlide).index;
    return typeof index === "number" && only.has(index);
  });
  const omitted: string[] = [];

  const projected = slides.map((rawSlide) => {
    const slide = asRecord(rawSlide);
    const slideId = typeof slide.slideId === "string" ? slide.slideId : "";
    const elements = Array.isArray(slide.elements) ? slide.elements : [];
    const level: DeckDetailLevel = detail === "full" || detail === "ids"
      ? detail
      : (detailed.has(slideId) ? "full" : "outline");
    const base = {
      slideId,
      index: slide.index,
      layout: slide.layout,
      title: slide.title,
      elementCount: elements.length,
    };
    if (level === "full") return { ...slide };
    if (level === "ids") {
      return {
        ...base,
        notes: slide.notes,
        elements: elements.map((rawElement) => {
          const element = asRecord(rawElement);
          const text = clipText(element.text, 80);
          return {
            id: element.id,
            type: element.type,
            ...(element.role ? { role: element.role } : {}),
            ...(element.name ? { name: element.name } : {}),
            ...(text ? { text } : {}),
          };
        }),
      };
    }
    if (slideId) omitted.push(slideId);
    return { ...base, ...(slide.notes ? { hasNotes: true } : {}) };
  });

  const out: Record<string, unknown> = { ...record, slides: projected };
  if (omitted.length > 0) {
    out.omittedSlideDetails = omitted;
    out.detailHint = "本次未展开的页只给索引；要元素明细用 deck_read detail=ids|full（可只读某几页）。";
  }
  return out;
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

/** 图片材料只下发稳定引用；本地路径仍在工具边界转成 data URL。 */
function imageOf(
  materialIdInput: unknown,
  imagePathInput: unknown,
  context: DeckToolContext,
  label: string,
): { dataUrl: string; fileName: string } {
  const materialId = typeof materialIdInput === "string" ? materialIdInput.trim() : "";
  if (materialId) {
    const image = loadMaterialImage(context.sessionId, materialId);
    return { dataUrl: `material://${materialId}`, fileName: image.title };
  }
  const imagePath = typeof imagePathInput === "string" ? imagePathInput.trim() : "";
  if (!imagePath) throw new Error(`${label} 需要 imagePath 或 materialId`);
  return readImageDataUrl(imagePath, context.cwd, context.pathPolicy);
}

/** 图片种子：materialId 优先，其次 imagePath；两者都没给返回 null（保持原样下发）。 */
function resolveSeedImage(value: unknown, context: DeckToolContext): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const hasMaterial = typeof record.materialId === "string" && record.materialId.trim() !== "";
  const hasPath = typeof record.imagePath === "string" && record.imagePath.trim() !== "";
  if (!hasMaterial && !hasPath) return null;
  const { dataUrl, fileName } = imageOf(record.materialId, record.imagePath, context, "图片");
  const next: Record<string, unknown> = {
    ...record,
    src: dataUrl,
    alt: typeof record.alt === "string" && record.alt.trim() ? record.alt : fileName,
  };
  delete next.imagePath;
  if (hasMaterial) next.materialId = record.materialId;
  return next;
}

/** deck_create 的 slides 种子里的 image 也解析成 data URL。 */
function attachSeedImages(seeds: unknown, context: DeckToolContext): unknown {
  if (!Array.isArray(seeds)) return seeds;
  return seeds.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
    const seed = { ...(raw as Record<string, unknown>) };
    if (seed.image) {
      const image = resolveSeedImage(seed.image, context);
      if (image) seed.image = image;
    }
    return seed;
  });
}

function attachImages(operations: unknown, context: DeckToolContext): Record<string, unknown>[] {
  if (!Array.isArray(operations)) throw new Error("operations 必须是数组");
  return operations.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`operations[${index}] 必须是对象`);
    }
    const operation = { ...(raw as Record<string, unknown>) };
    if ((operation.op === "add_slide" || operation.op === "set_image") && operation.image) {
      const image = resolveSeedImage(operation.image, context);
      if (image) return { ...operation, image };
    }
    if (operation.op === "add_image") {
      const { dataUrl, fileName } = imageOf(operation.materialId, operation.imagePath, context, `operations[${index}] add_image`);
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
          ...(typeof operation.materialId === "string" && operation.materialId.trim()
            ? { materialId: operation.materialId.trim().slice(0, 160) }
            : {}),
        },
      };
    }
    if (operation.op === "add_element") {
      const element = operation.element;
      if (element && typeof element === "object" && !Array.isArray(element)) {
        const record = element as Record<string, unknown>;
        const hasMaterial = typeof record.materialId === "string" && record.materialId.trim() !== "";
        const hasPath = typeof record.imagePath === "string" && record.imagePath.trim() !== "";
        if (record.type === "image" && (hasMaterial || hasPath)) {
          const { dataUrl, fileName } = imageOf(record.materialId, record.imagePath, context, `operations[${index}] add_element`);
          const next: Record<string, unknown> = { ...record, src: dataUrl, alt: typeof record.alt === "string" ? record.alt : fileName };
          delete next.imagePath;
          if (hasMaterial) next.materialId = record.materialId;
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
    "页面种子：layout、title、subtitle、bullets、image{materialId|imagePath} 等，字段见技能 deck。",
};

export function deckTemplatesTool(): MaxmaToolDescriptor {
  return {
    name: "deck_templates",
    label: "查看演示模板",
    description:
      "列出内置模板包（id、比例、pages）供 templateId 使用。",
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
      "新建并打开可编辑演示文稿；传 templateId 铺模板页，否则用 deck_apply 编辑。",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        subtitle: { type: "string" },
        aspect: { type: "string", enum: ["16:9", "4:3"] },
        themeId: { type: "string", enum: ["midnight", "paper", "forest", "clay", "ink"] },
        templateId: {
          type: "string",
          description: "模板包 ID",
        },
        slides: { type: "array", maxItems: 40, items: SLIDE_SEED_SCHEMA },
      },
      // 带 templateId 时标题可省略（用模板名兜底）。
      required: [],
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
        const slides = attachSeedImages(params.slides, context);
        const result = await deckCommand(context, "create", {
          ...params,
          ...(Array.isArray(slides) ? { slides } : {}),
        }) as Record<string, unknown>;
        const deckId = typeof result.deckId === "string" ? result.deckId : undefined;
        const memories = await loadExperienceMemoriesOnce(
          context.sessionId,
          "deck",
          `create:${deckId ?? "active"}`,
        );
        const { deck: _deck, ...rest } = result;
        return text(attachExperienceMemories({
          ok: true,
          ...rest,
          summary: projectDeckSummary(rest.summary, { detail: "ids" }),
          hint: "演示文稿已创建并显示在工作台。继续用 deck_apply add_slide 逐页添加内容。",
        }, memories), documentReceipt(context.sessionId, "deck", result, _toolCallId));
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
      "改前先读演示：revision、slideId、designReview、runbook；detail=outline|ids|full，slides 页码从1起，visual=true 附最多2页图。",
    parameters: {
      type: "object",
      properties: {
        visual: { type: "boolean" },
        detail: { type: "string", enum: ["outline", "ids", "full"] },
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
        const result = await deckCommand(context, "read", {}) as Record<string, unknown>;
        const deckId = typeof result.deckId === "string" ? result.deckId : undefined;
        const injectionPhase = params.visual === true ? "visual" : "outline";
        const memories = await loadExperienceMemoriesOnce(
          context.sessionId,
          "deck",
          `${injectionPhase}:${deckId ?? "active"}`,
        );
        const detail: DeckDetailLevel = typeof params.detail === "string" && DECK_DETAIL_LEVELS.has(params.detail)
          ? (params.detail as DeckDetailLevel)
          : "outline";
        const slideCount = typeof result.slideCount === "number" ? result.slideCount : 0;
        const requested = Array.isArray(params.slides)
          ? params.slides
            .map((value) => Number(value) - 1)
            .filter((value) => Number.isInteger(value) && value >= 0 && value < slideCount)
          : [];
        const slideIndexes = requested.length > 0 ? [...new Set(requested)] : undefined;
        const base = projectDeckSummary({ ok: true, ...result }, {
          detail,
          ...(slideIndexes ? { slideIndexes } : {}),
        }) as Record<string, unknown>;
        if (params.visual !== true) return text(attachExperienceMemories(base, memories), documentReceipt(context.sessionId, "deck", result, _toolCallId));
        const indexes = requested.length > 0
          ? [...new Set(requested)].slice(0, 2)
          : Array.from({ length: Math.min(2, slideCount) }, (_, index) => index);
        let rendered: {
          slides?: Array<{ index?: number; slideId?: string; title?: string; dataUrl?: string }>;
          runbook?: unknown;
        };
        try {
          rendered = await deckCommand(context, "render", { indexes, scale: 0.75 }, 45_000) as typeof rendered;
        } catch (error) {
          // 渲染要浏览器画布：面板不在线时本次不做视觉复查，但正文照常返回。
          return text(attachExperienceMemories({
            ...base,
            visualWarning: `本次未做视觉复查（${error instanceof Error ? error.message : String(error)}）；内容照常可用，面板打开后可重试 visual=true`,
          }, memories), documentReceipt(context.sessionId, "deck", result, _toolCallId));
        }
        const images = (rendered.slides ?? [])
          .filter((slide) => typeof slide.dataUrl === "string" && slide.dataUrl.startsWith("data:image/png;base64,"));
        if (images.length === 0) {
          return text(attachExperienceMemories({ ...base, visualWarning: "页面渲染未返回图片" }, memories), documentReceipt(context.sessionId, "deck", result, _toolCallId));
        }
        return {
          details: documentReceipt(context.sessionId, "deck", result, _toolCallId),
          content: [
            {
              type: "text",
              text: JSON.stringify(attachExperienceMemories({
                ...base,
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
      "原子批量编辑演示并返回 designReview：add_slide、add_image（imagePath 或 materialId）、update 等，见技能 deck；改已有内容传 baseRevision。",
    parameters: {
      type: "object",
      properties: {
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 60,
          items: { type: "object", required: ["op"], additionalProperties: true },
          description: "操作列表。",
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
        const rawOperations = operationRecords(params.operations);
        const wantsApproval = hasOperation(rawOperations, "approve_outline");
        const skipStages = guardedSkipStages(rawOperations);
        const fastMode = wantsFastMode(rawOperations);
        const writesOutline = hasOperation(rawOperations, "set_outline");
        const addsResearch = hasOperation(rawOperations, "add_research");

        // 1) 研究结论必须有出处：账本里的 URL / 工作区内文件 / 明写用户提供。
        const sourceFailure = addsResearch ? researchSourceFailure(context, rawOperations) : null;
        if (sourceFailure) return failure(sourceFailure);

        // 2) 闸门都是「状态 + 本调用」的组合判断，所以每次只需要读一次 runbook。
        const runbook = wantsApproval || skipStages.length > 0 || fastMode || writesOutline
          ? await readDeckRunbook(context)
          : undefined;

        // 3) 进大纲之前必须有研究记录，或用户确认跳过研究。
        if (writesOutline) {
          const blocked = researchGateFailure(runbook, { hasResearchInCall: hasResearchInCall(rawOperations) });
          if (blocked) return failure(blocked);
        }

        // 4) 大纲确认：与用户对齐逐页结构。
        if (wantsApproval) {
          if (!runbook) return failure("当前演示文稿没有工作流状态，无法确认大纲");
          const plan = Array.isArray(runbook.plan) ? runbook.plan as Array<Record<string, unknown>> : [];
          if (plan.length === 0) {
            return failure("还没有逐页大纲：先 deck_apply set_outline 写入每页标题、结论与版式");
          }
          const researchBlocked = researchGateFailure(runbook, { hasResearchInCall: false });
          if (researchBlocked) return failure(researchBlocked);
          const lines = plan.slice(0, 24).map((item, index) => {
            const title = typeof item.title === "string" ? item.title : "";
            const point = item.point ? ` — ${String(item.point)}` : "";
            const layout = item.layout ? ` [${String(item.layout)}]` : "";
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

        // 5) 跳过受保护阶段要用户点确认——只有确认过的跳过才会落成 approvedBy="user"。
        let approvedSkips: string[] = [];
        if (skipStages.length > 0) {
          const confirmed = await confirmSkipStages({
            sessionId: context.sessionId,
            toolName: "deck_apply",
            stages: skipStages,
            reason: skipReason(rawOperations),
            sendEvent: context.sendEvent,
          });
          if (!confirmed) {
            return failure(
              "跳过未获用户确认：先把该阶段做完（研究用 web_search/web_fetch + add_research；大纲用 set_outline + approve_outline；" +
              "审阅用 deck_read visual=true），或让用户明确同意跳过。",
            );
          }
          approvedSkips = skipStages;
        }

        // 6) 快速模式等于一次放掉四道闸门，同样要用户点。
        if (fastMode) {
          const confirmed = await confirmFastMode({
            sessionId: context.sessionId,
            toolName: "deck_apply",
            sendEvent: context.sendEvent,
          });
          if (!confirmed) {
            return failure("快速模式未获用户确认：按引导模式推进（对齐 → 研究 → 大纲 → 制作 → 审阅），或继续问用户。");
          }
        }

        const operations = sanitizeSkipOperations(
          attachImages(params.operations, context),
          approvedSkips,
        );
        const result = await deckCommand(context, "apply", {
          operations,
          ...(typeof params.baseRevision === "number" && Number.isFinite(params.baseRevision)
            ? { baseRevision: params.baseRevision }
            : {}),
        }) as Record<string, unknown>;
        const touched = new Set<string>();
        for (const key of ["touchedSlideIds", "addedSlideIds"]) {
          const list = result[key];
          if (Array.isArray(list)) {
            for (const item of list) if (typeof item === "string") touched.add(item);
          }
        }
        const selectedSlideId = typeof result.selectedSlideId === "string" ? result.selectedSlideId : null;
        if (selectedSlideId) touched.add(selectedSlideId);
        const { deck: _deck, summary, ...rest } = result;
        return text({
          ok: true,
          ...rest,
          summary: projectDeckSummary(summary, { detail: "outline", detailedSlideIds: touched }),
          hint: "演示文稿已更新；研究材料已自动写入 runbook。图片与视觉参考继续直接使用 runbook.researchMaterialIds / material_research 返回的 materialId；本次改动页已展开明细，其余页只给索引。",
        }, documentReceipt(context.sessionId, "deck", result, _toolCallId));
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
      "导出原生可编辑 .pptx。默认写到 deck-exports/<标题>.pptx；" +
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
        const result = await deckCommand(context, "export", {}) as {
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
        const bytes = await exportDeckToPptx(result.deck, context.sessionId);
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
        }, documentReceipt(context.sessionId, "deck", result, _toolCallId));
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
        const result = await deckCommand(context, "import", { deck: imported.deck }) as Record<string, unknown>;
        const { deck: _deck, ...rest } = result;
        return text({
          ok: true,
          sourcePath: resolved,
          warnings: imported.warnings,
          stats: imported.stats,
          ...rest,
          summary: projectDeckSummary(rest.summary, { detail: "ids" }),
        }, documentReceipt(context.sessionId, "deck", result, _toolCallId));
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

/** 供统一运行时入口与 LLM 工具共用同一份面板命令执行体（含无面板回退与研究同步）。 */
export { deckCommand as runDeckCommand };
