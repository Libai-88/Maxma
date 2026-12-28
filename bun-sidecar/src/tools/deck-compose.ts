import { randomUUID } from "node:crypto";
import { auditDeck } from "../../../web/src/lib/deckAudit";
import { compileDeckBrief, deckDeliveryCheck, type DeckBrief, type DeckPageBrief } from "../../../web/src/lib/deckComposition";
import { getMaterial } from "../store/agent-store";
import { resolveDeckEvidence } from "../evidence/deck";
import type { DeckToolContext } from "./deck";
import type { MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";
import type { PhotoAsset } from "../../../web/src/lib/deckPhoto";
import { promotionLayouts } from "../../../web/src/lib/deckPromotion";

const string = { type: "string" } as const;
const source = { type: "object", properties: { claimId: string, referenceId: string }, required: ["claimId", "referenceId"] };
const evidence = { type: "object", properties: { materialId: string, excerpt: string, source } };
const point = { type: "object", properties: { ...evidence.properties, label: string, unit: string, value: { type: "number" } },
  required: ["label", "unit", "value"] };
const page = {
  type: "object",
  properties: {
    title: string,
    kind: { type: "string", description: "决策结论与两个以上出处并排用 conclusion-evidence", enum: ["cover", "explanation", "process", "trend", "comparison", "lookup", "image", "closing", "conclusion-evidence"] },
    bullets: { type: "array", items: string, maxItems: 12 },
    design: { type: "object", description: "宣传逐页设计：poster 全幅身份封面；editorial 实景主题正文；milestones 三个步骤（要点用 短标题｜说明，可无图）；statement 收尾行动。照片页的 subject 需逐字出现在页面文案及现有材料标题或摘要中。",
      properties: { layout: { type: "string", enum: [...promotionLayouts] }, subject: string,
        topic: { type: "string", description: "正文承担的全稿覆盖主题，原样出现在该页标题或正文里。" } }, required: ["layout"] },
    evidence: { type: "array", items: evidence, maxItems: 8, description: "大学办学页至少有一条正文原样写出的学科、培养项目或科研机构名称，并引用含它的原文。" },
    metric: { type: "string", description: "每条数据摘录原文中逐字出现的指标名，例如活跃率。口径与时间写到要点和 evidence。" },
    points: { type: "array", items: point, maxItems: 8 },
    gap: { type: "object", description: "关键差值页。actualLabel 对应一个 points 标签，target 是原文中的门槛，targetSource 是门槛的证据指针。程序计算差值。",
      properties: { actualLabel: string, target: { type: "number" }, targetSource: source },
      required: ["actualLabel", "target", "targetSource"] },
    image: { type: "object", description: "宣传封面与图文正文分别用 cover 和 image。大学封面用材料标题或摘要明确标出的校门、广场、图书馆等地标照。",
      properties: { materialId: string, caption: string,
        alternatives: { type: "array", maxItems: 7, items: { type: "object", properties: { materialId: string, caption: string }, required: ["materialId", "caption"] } },
        focus: { type: "object", description: "仅在已核对图片时填主体坐标，原图左上为 (0,0)，右下为 (1,1)。",
          properties: { x: { type: "number", minimum: 0, maximum: 1 }, y: { type: "number", minimum: 0, maximum: 1 } }, required: ["x", "y"] },
      }, required: ["materialId", "caption"] },
  },
  required: ["title"],
};

type Command = (action: "compose-preview" | "compose-publish", args: Record<string, unknown>, timeout?: number) => Promise<unknown>;
interface Preview {
  base: unknown;
  rendered: number[];
  blank?: number[];
  images: Array<{ index: number; dataUrl: string }>;
}
const text = (payload: unknown): MaxmaToolResult => ({ content: [{ type: "text", text: JSON.stringify(payload) }] });

function requestedPromotion(context: DeckToolContext): boolean {
  const messages = context.getSessionMessages?.() as Array<{ role?: string; content?: unknown }> | undefined;
  const content = messages?.findLast((message) => message.role === "user")?.content;
  const prompt = typeof content === "string" ? content : Array.isArray(content)
    ? content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n")
    : "";
  const action = /制作|做|生成|设计|帮我出|准备|\b(?:create|make|build|draft)\b/i;
  const purpose = /(?:宣传|推广)(?:用的?|性|类)?\s*(?:PPTX?|演示文稿|幻灯片)|(?:PPTX?|演示文稿|幻灯片)\s*(?:，|,)?\s*(?:用来|用于|来)?\s*(?:宣传|推广)|\b(?:promotional|marketing)\s+(?:deck|presentation|slides)\b/i;
  return prompt.split(/[。！？\n]/).some((sentence) => action.test(sentence) && purpose.test(sentence) &&
    !/(?:不用|不要|无需|不做|不用于)\s*(?:宣传|推广)/.test(sentence));
}

export function deckComposeTools(context: DeckToolContext, command: Command): MaxmaToolDescriptor[] {
  let candidate: { id: string; brief: DeckBrief; compiled: ReturnType<typeof compileDeckBrief>; preview: Preview;
    visual: boolean; sampled: number[]; expires: number; finishing: boolean } | undefined;
  const material = (id: string) => getMaterial(id, context.sessionId);
  async function compile(brief: DeckBrief) {
    let profiles: Record<string, Partial<PhotoAsset>> | undefined;
    if (brief.profile === "promotion") {
      const ids = [...new Set(brief.pages.flatMap(({ image }) => image ? [image.materialId, ...(image.alternatives ?? []).slice(0, 7).map(({ materialId }) => materialId)] : []))];
      const result = await command("compose-preview", { assetIds: ids.filter((id) => material(id)?.kind === "image") }, 18_000) as { profiles?: Record<string, Partial<PhotoAsset>> };
      if (!result.profiles) throw new Error("宣传稿的素材核对需要可用的工作台预览。打开演示后重试。");
      profiles = result.profiles;
    }
    return compileDeckBrief(brief, material, resolveDeckEvidence(context.sessionId), profiles);
  }
  function findings(compiled: ReturnType<typeof compileDeckBrief>) {
    const report = deckDeliveryCheck(compiled.deck);
    return {
      blockers: report.blockers.slice(0, 12),
      warnings: [...compiled.diagnostics, ...auditDeck(compiled.deck).issues.map((issue) => ({
        page: typeof issue.slideIndex === "number" ? issue.slideIndex + 1 : null, message: issue.message,
      }))].slice(0, 18),
    };
  }
  function previewResult(payload: Record<string, unknown>, preview: Preview) {
    const result = text(payload);
    for (const image of preview.images) if (image.dataUrl.startsWith("data:image/png;base64,")) {
      result.content.push({ type: "image", data: image.dataUrl.slice("data:image/png;base64,".length), mimeType: "image/png" });
    }
    return result;
  }

  const prepare: MaxmaToolDescriptor = {
    name: "deck_compose", label: "规划并检查演示初稿", approval: "read",
    description: "按页传结论、证据和数据，调用 deck_compose_finish 保存。宣传稿先定各页主视觉，用 deck_assets 查找并保存相关真实图片，封面和图文页传 image；封面的第一条 bullet 是面向观众的副标题。可跳回原文的引用使用 material_evidence.save 返回的 source={claimId,referenceId}，结论写入 evidence，图表每点写入 points 并引用 XLSX 单元格；其它研究摘录用 materialId+excerpt。趋势用有序时间点，对比同口径。具备读图能力才传 visual=true。图片附证据图注。",
    parameters: {
      type: "object",
      properties: {
        title: string, audience: string, objective: string, themeId: string, visual: { type: "boolean" },
        profile: { type: "string", enum: ["promotion"], description: "学校、机构、产品宣传成稿使用 promotion，并为每页提供 design。" },
        coverage: { type: "array", items: string, minItems: 2, maxItems: 4, description: "宣传稿希望观众记住的 2–4 个不同主题。大学宣传至少包含一项办学辨识度与一项校园/参访主题。正文页用 design.topic 承担。" },
        pages: { type: "array", items: page, minItems: 2, maxItems: 24 },
      },
      required: ["title", "audience", "objective", "pages"],
    },
    execute: (_id, raw) => execute("prepare", raw),
  };
  const finish: MaxmaToolDescriptor = {
    name: "deck_compose_finish", label: "保存可编辑演示", approval: "write",
    description: "提交 deck_compose 的候选稿，可一次按页返修。无须修订时只传 candidateId。",
    parameters: {
      type: "object", properties: { candidateId: string, coverage: { type: "array", items: string, minItems: 2, maxItems: 4 },
        replacements: { type: "array", items: { type: "object",
        properties: { pageNumber: { type: "integer", minimum: 1 }, page }, required: ["pageNumber", "page"] } } },
      required: ["candidateId"],
    },
    execute: (_id, raw) => execute("finish", raw),
  };
  return [prepare, finish];

    async function execute(phase: "prepare" | "finish", raw: unknown): Promise<MaxmaToolResult> {
      const args = raw as Partial<DeckBrief> & { candidateId?: string; visual?: boolean;
        replacements?: Array<{ pageNumber: number; page: DeckPageBrief }> };
      try {
        if (phase === "prepare") {
          if (candidate?.finishing) throw new Error("正在保存演示初稿");
          if (!args.title?.trim() || !args.audience?.trim() || !args.objective?.trim() || !args.pages ||
              args.pages.length < 2 || args.pages.length > 24 || args.pages.some((item) => !item.title.trim())) {
            throw new Error("请填写标题、受众、目的和 2 至 24 页结论");
          }
          const profile = args.profile ?? (requestedPromotion(context) ? "promotion" : undefined);
          const topics = profile === "promotion" && !args.coverage
            ? [...new Set(args.pages.slice(1, -1).flatMap(({ design }) => design?.topic?.trim() ? [design.topic.trim()] : []))]
            : [];
          const coverage = args.coverage ?? (topics.length >= 2 && topics.length <= 4 ? topics : undefined);
          const brief: DeckBrief = { title: args.title, audience: args.audience, objective: args.objective,
            themeId: args.themeId, pages: args.pages, profile, coverage };
          const compiled = await compile(brief);
          const report = findings(compiled);
          const designPages = compiled.deck.slides.flatMap(({ layout }, index) => layout === "key-gap" || layout === "conclusion-evidence" ? [index] : []);
          const priorityPages = [...new Set([...report.blockers.map((issue) => issue.slideIndex),
            ...designPages, ...compiled.diagnostics.map(({ page }) => page - 1), 0, 1])].slice(0, 2);
          const preview = await command("compose-preview", { deck: compiled.deck, images: args.visual ? priorityPages : [] }, 12_000) as Preview;
          const id = randomUUID();
          const sampled = preview.images.map(({ index }) => index + 1);
          candidate = { id, brief, compiled, preview: { ...preview, images: [] }, visual: args.visual === true, sampled, expires: Date.now() + 180_000, finishing: false };
          return previewResult({ ok: true, candidateId: id, ...report, renderedPages: preview.rendered, blankPages: preview.blank,
            suppliedForReview: sampled, ...(profile ? { profile } : {}),
            next: profile === "promotion"
              ? "调用 deck_compose_finish 修复列出的宣传稿阻断。用 coverage 指定 2–4 个主题，用 replacements 补齐页码、design.layout、题图主体或正文主题。"
              : "现在调用 deck_compose_finish。按页修复素材与构图阻断；无需修订时省略 replacements。" }, preview);
        }
        const current = candidate;
        if (!current || current.id !== args.candidateId || Date.now() > current.expires || current.finishing) {
          throw new Error("演示候选稿不存在、已过期或正在提交");
        }
        const pages = current.brief.pages.slice();
        const touched = new Set<number>();
        for (const item of args.replacements ?? []) {
          if (!Number.isInteger(item.pageNumber) || item.pageNumber < 1 || item.pageNumber > pages.length ||
              !item.page?.title.trim() || touched.has(item.pageNumber)) throw new Error("请提供有效且不重复的返修页码和标题");
          touched.add(item.pageNumber);
          pages[item.pageNumber - 1] = item.page;
        }
        current.finishing = true;
        try {
          const brief = { ...current.brief, pages, coverage: args.coverage ?? current.brief.coverage };
          const changed = touched.size > 0 || Boolean(args.coverage);
          const compiled = changed ? await compile(brief) : current.compiled;
          const report = findings(compiled);
          const preview = changed || (compiled.deck.promotion && (current.preview.blank?.length || current.preview.rendered.length < compiled.deck.slides.filter(({ hidden }) => !hidden).length))
            ? await command("compose-preview", { deck: compiled.deck, images: compiled.deck.promotion && current.visual ? [...touched].map((page) => page - 1) : [] }, 18_000) as Preview
            : current.preview;
          const sampled = [...current.sampled.filter((page) => !touched.has(page)), ...preview.images.map(({ index }) => index + 1)];
          const unrendered = compiled.deck.slides.flatMap((slide, index) => slide.hidden || preview.rendered.includes(index + 1) ? [] : [index + 1]);
          if (compiled.deck.promotion && (report.blockers.length || unrendered.length || preview.blank?.length)) {
            current.brief = brief;
            current.compiled = compiled;
            current.preview = { ...preview, base: current.preview.base, images: [] };
            current.sampled = sampled;
            return previewResult({ ok: false, candidateId: current.id, ...report, unrenderedPages: unrendered,
              blankPages: preview.blank, suppliedForReview: sampled, next: "宣传稿仍是候选稿。修复列出的页面后再次调用 deck_compose_finish。" }, preview);
          }
          const saved = await command("compose-publish", { deck: compiled.deck, base: current.preview.base }) as Record<string, unknown>;
          candidate = undefined;
          return previewResult({ ok: true, deckId: saved.deckId, revision: saved.revision,
            renderedPages: preview.rendered, suppliedForReview: sampled,
            ...report, draft: report.blockers.length > 0 || report.warnings.length > 0,
            next: compiled.deck.promotion ? "最终页面已通过渲染检查。调用 deck_export 交付并验证实际 PPTX。" :
              "文稿已保存。直接汇报结果和需要人工确认的页面；只有用户明确需要文件时再导出。" }, preview);
        } finally {
          current.finishing = false;
        }
      } catch (error) {
        return text({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
}
