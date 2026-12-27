import { createHash } from "node:crypto";
import * as path from "node:path";
import { readWorkspaceRoots } from "../../../bun-shared/workspace-roots";
import { resolveWorkspacePath } from "../../../bun-shared/workspace-path";
import { findBlockerPath } from "../blocker";
import { PathPolicy } from "../kernel/path-policy";
import { maxmaDataRoot } from "../kernel/project-paths";
import { capturePassage, parseLocator, parseSource, readSnapshot } from "../evidence/source";
import { saveEvidenceClaims, type EvidenceClaim, type EvidenceReference } from "../evidence/store";
import { textResult, type MaxmaToolDescriptor } from "./descriptor";

const idFor = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 24);
const inside = (relative: string) => !!relative && !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
const locationSchema = {
  type: "object", required: ["kind"],
  properties: {
    kind: { type: "string", enum: ["pdf", "text", "docx", "xlsx"], description: "Markdown 与纯文本都用 text" },
    page: { type: "integer", minimum: 1 },
    start: { type: "integer", minimum: 1, description: "text 的起始行或 docx 的起始段落，从 1 开始" },
    end: { type: "integer", minimum: 1, description: "结束行或段，单个位置与 start 相同" },
    sheet: { type: "string" }, range: { type: "string" },
    headerRow: { type: "integer", minimum: 1 }, keyColumn: { type: "string" },
  },
};

export function materialEvidenceTool(sessionId: string, cwd: string, policy = new PathPolicy({ cwd, roots: [cwd] })): MaxmaToolDescriptor {
  return {
    name: "material_evidence",
    label: "资料证据核验",
    description: "在资料工作台保存可核验结论。先用 doc_search/doc_read 找证据；action=read 从授权文件读精确位置并返回 version，action=save 保存结论及引用，原文已变更需重新读取。PDF 保存时 quote 必须是原文中的唯一句子。找不到证据时 references 传空数组。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["read", "save"] },
        source: { type: "object", required: ["path", "locator"], properties: {
          path: { type: "string" }, locator: locationSchema,
        } },
        claims: { type: "array", maxItems: 12, items: {
          type: "object", required: ["text", "references"],
          properties: {
            text: { type: "string" },
            references: { type: "array", maxItems: 6, items: {
              type: "object", required: ["path", "locator", "version"], properties: {
                path: { type: "string" }, locator: locationSchema, version: { type: "string" },
                quote: { type: "string", description: "PDF 原句" },
              },
            } },
          },
        } },
      },
      required: ["action"],
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, params, signal) {
      try {
        const rootsFile = path.join(maxmaDataRoot(), "api", "data", "workspaces.json");
        const roots = readWorkspaceRoots(rootsFile).sort((a, b) => b.realpath.length - a.realpath.length);
        const snapshots = new Map<string, Promise<{ version: string; source: Awaited<ReturnType<typeof parseSource>> }>>();
        async function read(input: unknown, saving: boolean) {
          signal?.throwIfAborted();
          const { path: requested, locator, version, quote } = (input ?? {}) as Record<string, unknown>;
          if (typeof requested !== "string" || !requested.trim() || requested.length > 2048) throw new Error("缺少文件路径");
          const decision = policy.check(requested, "read");
          if (!decision.allowed) throw new Error("证据路径超出当前任务的读取权限");
          const target = decision.resolved ?? path.resolve(cwd, requested);
          const root = roots.find((item) => inside(path.relative(item.realpath, target)));
          if (!root) throw new Error("请先在文件工作台授权来源文件所在的目录");
          const relative = path.relative(root.realpath, target).split(path.sep).join("/");
          const file = resolveWorkspacePath(root, relative);
          if (findBlockerPath(file) !== null) throw new Error("来源路径受 MaxmaBlocker 保护");
          const location = parseLocator(locator);
          if (saving && location.kind === "pdf" && (typeof quote !== "string" || quote.trim().length < 4 || quote.length > 2000)) {
            throw new Error("PDF 引用需要 4 至 2000 字的原文摘录");
          }
          let pending = snapshots.get(file);
          if (!pending) {
            if (snapshots.size >= 12) throw new Error("每次最多核验 12 个来源文件");
            pending = readSnapshot(file).then(async (snapshot) => ({
              version: snapshot.version, source: await parseSource(file, snapshot.bytes),
            }));
            snapshots.set(file, pending);
          }
          const snapshot = await pending;
          if (saving && version !== snapshot.version) throw new Error(`${requested} 已变更，请通过 read 重新读取`);
          const result = capturePassage(snapshot.source, location, typeof quote === "string" ? quote : undefined);
          return { rootId: root.id, path: relative, baseline: result, baselineVersion: snapshot.version,
            current: result, version: snapshot.version, reason: null };
        }

        if (params.action === "read") {
          const ref = await read(params.source, false);
          const output = { path: (params.source as { path: string }).path, locator: ref.baseline.locator, version: ref.version, excerpt: ref.baseline.excerpt };
          return textResult(JSON.stringify(output), { ok: true, source: output });
        }
        if (params.action !== "save" || !Array.isArray(params.claims) || !params.claims.length || params.claims.length > 12) {
          throw new Error("请提交 1 至 12 条结论");
        }
        const claims: EvidenceClaim[] = [];
        for (const entry of params.claims) {
          const text = typeof entry?.text === "string" ? entry.text.trim() : "";
          if (!text || text.length > 1600 || !Array.isArray(entry.references) || entry.references.length > 6) throw new Error("结论或引用格式无效");
          const references = new Map<string, EvidenceReference>();
          for (const input of entry.references) {
            const ref = await read(input, true);
            const id = idFor(JSON.stringify([ref.rootId, ref.path, ref.baseline.locator, ref.baseline.signature]));
            references.set(id, { ...ref, id });
          }
          const ids = [...references.keys()].sort();
          claims.push({ id: idFor(JSON.stringify([text, ids])), text, confirmed: false, references: [...references.values()] });
        }
        signal?.throwIfAborted();
        saveEvidenceClaims(sessionId, claims);
        const saved = claims.map(({ id, references }) => ({ id, references: references.length,
          referenceIds: references.map((reference) => reference.id) }));
        return textResult(JSON.stringify({ saved }), { ok: true, saved });
      } catch (error) {
        return textResult(error instanceof Error ? error.message : String(error), { ok: false });
      }
    },
  };
}
