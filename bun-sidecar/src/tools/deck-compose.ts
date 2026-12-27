import { randomUUID } from "node:crypto";
import { auditDeck } from "../../../web/src/lib/deckAudit";
import { compileDeckBrief, deckDeliveryCheck, type DeckBrief, type DeckPageBrief } from "../../../web/src/lib/deckComposition";
import { getMaterial } from "../store/agent-store";
import { resolveDeckEvidence } from "../evidence/deck";
import type { DeckToolContext } from "./deck";
import type { MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";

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
    evidence: { type: "array", items: evidence, maxItems: 8 },
    metric: { type: "string", description: "每条数据摘录原文中逐字出现的指标名，例如活跃率。口径与时间写到要点和 evidence。" },
    points: { type: "array", items: point, maxItems: 8 },
    gap: { type: "object", description: "关键差值页。actualLabel 对应一个 points 标签，target 是原文中的门槛，targetSource 是门槛的证据指针。程序计算差值。",
      properties: { actualLabel: string, target: { type: "number" }, targetSource: source },
      required: ["actualLabel", "target", "targetSource"] },
    image: { type: "object", properties: { materialId: string, caption: string }, required: ["materialId", "caption"] },
  },
  required: ["title"],
};

type Command = (action: "compose-preview" | "compose-publish", args: Record<string, unknown>, timeout?: number) => Promise<unknown>;
interface Preview {
  base: unknown;
  rendered: number[];
  images: Array<{ index: number; dataUrl: string }>;
}
const text = (payload: unknown): MaxmaToolResult => ({ content: [{ type: "text", text: JSON.stringify(payload) }] });

export function deckComposeTools(context: DeckToolContext, command: Command): MaxmaToolDescriptor[] {
  let candidate: { id: string; brief: DeckBrief; compiled: ReturnType<typeof compileDeckBrief>; preview: Preview;
    sampled: number[]; expires: number; finishing: boolean } | undefined;
  const compile = (brief: DeckBrief) => compileDeckBrief(brief, (id) => getMaterial(id, context.sessionId), resolveDeckEvidence(context.sessionId));
  function findings(compiled: ReturnType<typeof compile>) {
    const report = deckDeliveryCheck(compiled.deck);
    return {
      blockers: report.blockers.slice(0, 12),
      warnings: [...compiled.diagnostics, ...auditDeck(compiled.deck).issues.map((issue) => ({
        page: typeof issue.slideIndex === "number" ? issue.slideIndex + 1 : null, message: issue.message,
      }))].slice(0, 18),
    };
  }

  const prepare: MaxmaToolDescriptor = {
    name: "deck_compose", label: "规划并检查演示初稿", approval: "read",
    description: "按页传结论、证据和数据，调用 deck_compose_finish 保存。可跳回原文的引用使用 material_evidence.save 返回的 source={claimId,referenceId}，结论写入 evidence，图表每点写入 points 并引用 XLSX 单元格；其它研究摘录用 materialId+excerpt。趋势用有序时间点，对比同口径。具备读图能力才传 visual=true。图片附证据图注。",
    parameters: {
      type: "object",
      properties: {
        title: string, audience: string, objective: string, themeId: string, visual: { type: "boolean" },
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
      type: "object", properties: { candidateId: string, replacements: { type: "array", items: { type: "object",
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
          const brief: DeckBrief = { title: args.title, audience: args.audience, objective: args.objective,
            themeId: args.themeId, pages: args.pages };
          const compiled = compile(brief);
          const report = findings(compiled);
          const designPages = compiled.deck.slides.flatMap(({ layout }, index) => layout === "key-gap" || layout === "conclusion-evidence" ? [index] : []);
          const priorityPages = [...new Set([...report.blockers.map((issue) => issue.slideIndex),
            ...designPages, ...compiled.diagnostics.map(({ page }) => page - 1), 0, 1])].slice(0, 2);
          const preview = await command("compose-preview", { deck: compiled.deck, images: args.visual ? priorityPages : [] }, 12_000) as Preview;
          const id = randomUUID();
          const sampled = preview.images.map(({ index }) => index + 1);
          candidate = { id, brief, compiled, preview: { ...preview, images: [] }, sampled, expires: Date.now() + 180_000, finishing: false };
          const result = text({ ok: true, candidateId: id, ...report, renderedPages: preview.rendered,
            suppliedForReview: sampled, next: "现在调用 deck_compose_finish。优先修复能从原始材料解决的图表和事实问题；无需修订时省略 replacements。" });
          for (const image of preview.images) {
            if (image.dataUrl.startsWith("data:image/png;base64,")) {
              result.content.push({ type: "image", data: image.dataUrl.slice("data:image/png;base64,".length), mimeType: "image/png" });
            }
          }
          return result;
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
          const compiled = touched.size ? compile({ ...current.brief, pages }) : current.compiled;
          const report = findings(compiled);
          const preview = touched.size
            ? await command("compose-preview", { deck: compiled.deck, images: [] }, 12_000) as Preview
            : current.preview;
          const saved = await command("compose-publish", { deck: compiled.deck, base: current.preview.base }) as Record<string, unknown>;
          candidate = undefined;
          return text({ ok: true, deckId: saved.deckId, revision: saved.revision,
            renderedPages: preview.rendered, suppliedForReview: current.sampled.filter((page) => !touched.has(page)),
            ...report, draft: report.blockers.length > 0 || report.warnings.length > 0,
            next: "文稿已保存。直接汇报结果和需要人工确认的页面；只有用户明确需要文件时再导出。" });
        } finally {
          current.finishing = false;
        }
      } catch (error) {
        return text({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
}
