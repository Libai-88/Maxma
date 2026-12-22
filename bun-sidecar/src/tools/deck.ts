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
    "单页种子：layout=cover|section|title-bullets|two-column|quote|closing|table|chart|image-right|image-left|image-top|image-cover|blank；" +
    "title、subtitle、bullets[]、notes；table={rows,headerRow}；chart={chartType,labels,series}；quote/attribution；" +
    "image={imagePath,alt?,caption?,fit} 配图文版式放入固定槽位。版式与文案规则见技能 deck。",
};

export function deckTemplatesTool(): MaxmaToolDescriptor {
  return {
    name: "deck_templates",
    label: "查看演示模板",
    description:
      "列出内置演示模板包：返回每套的 id、名称、比例、页数与版式页，供 deck_create 的 templateId 使用（来源 hugohe3/ppt-master）。",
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
      "在工作台新建可编辑演示文稿并打开「演示」面板，返回 deckId、revision 与摘要。" +
      "themeId=midnight|paper|forest|clay|ink；aspect=16:9|4:3；" +
      "templateId 传 deck_templates 的模板 ID 会整份铺开版式页（缺省跟随模板）。" +
      "整份 PPT 先用它建文档，再用 deck_apply 每次 add_slide 加一页。",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "演示标题" },
        subtitle: { type: "string", description: "副标题（可选）" },
        aspect: { type: "string", enum: ["16:9", "4:3"] },
        themeId: { type: "string", enum: ["midnight", "paper", "forest", "clay", "ink"] },
        templateId: {
          type: "string",
          description: "可选：内置模板包 ID，来自 deck_templates；传了则按模板整份铺开页面",
        },
        slides: { type: "array", maxItems: 40, items: SLIDE_SEED_SCHEMA, description: "可选：初始页面；缺省只创建封面" },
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
        ));
        return text({
          ok: true,
          ...(result as Record<string, unknown>),
          hint: "演示文稿已创建并显示在工作台。继续用 deck_apply add_slide 逐页添加内容。",
        });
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
      "读取当前演示文稿：标题、主题、revision、每页 slideId 与元素 ID/文字/坐标。改已有页或元素前先调用，不要猜 ID。",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    approval: "read",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      parseArgs(rawParams);
      try {
        const result = replyOrThrow(await deckCommandBroker.request(
          context.sessionId,
          "read",
          {},
          context.sendEvent,
        ));
        return text({ ok: true, ...(result as Record<string, unknown>) });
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
      "增量编辑演示文稿（PPT/幻灯片）；一次传 operations 数组，按顺序原子执行并只留一条撤销。" +
      "核心操作：add_slide(layout,title,subtitle,bullets,notes,table,chart,quote,attribution,image,afterSlideId,index)、" +
      "update_slide、set_image(slideId,image={imagePath,fit}|null)、remove_slide/move_slide/duplicate_slide/select_slide、" +
      "set_theme、set_title、add_element/update_element/remove_element、add_image、add_table；完整字段与边界见技能 deck。" +
      "逐页生成时每次只放一条 add_slide；改已有内容传 baseRevision，冲突先 deck_read 再重试；导出前自动预检版式与文案。",
    parameters: {
      type: "object",
      properties: {
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 60,
          items: { type: "object", required: ["op"], additionalProperties: true },
          description: "按顺序执行的操作列表；单页生成只放一条 add_slide。",
        },
        baseRevision: {
          type: "number",
          description: "可选：编辑已有页面/元素时传上次 deck_read 或 deck_apply 返回的 revision；追加新页可不传。",
        },
      },
      required: ["operations"],
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = parseArgs(rawParams);
      try {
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
      "把当前工作台演示文稿导出为原生可编辑 .pptx（文本框、形状、图片、表格、图表均保留为 PowerPoint 原生对象）。" +
      "默认写到工作区 deck-exports/<标题>.pptx；outputPath 可指定相对工作区或绝对路径。导出后可继续用其他工具打开或交付。",
    parameters: {
      type: "object",
      properties: {
        outputPath: { type: "string", description: "可选：输出 .pptx 路径（相对工作区或绝对路径）" },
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
        )) as { deck?: Record<string, unknown>; suggestedName?: string };
        if (!result.deck) throw new Error("没有可导出的演示文稿");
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
      "读取工作区内已有的 .pptx 并导入为工作台可编辑演示文稿（覆盖基础文本框、形状、图片、表格）。" +
      "SmartArt、组合、动画、媒体等复杂对象不会静默丢失，会在 warnings 里列出；原文件保持不变。",
    parameters: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "要导入的 .pptx 路径（相对工作区或绝对路径）" },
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
