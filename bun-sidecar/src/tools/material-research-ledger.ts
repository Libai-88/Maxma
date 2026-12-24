/**
 * 材料研究与演示/画布 runbook 之间的轻量同步账本。
 *
 * material_research 不直接依赖某个面板。研究完成后先把待同步记录放在当前
 * 会话的内存账本里；演示或画布下一次收到工具命令时，再把记录写入对应 runbook。
 * 这样不会为了记录研究强行打开两个面板，也不会把工作台顶部塞进新的入口。
 */

import { graphEnabled, listObjects, getObject, putObject } from "../store/object-store";
import { getMaterial } from "../store/agent-store";
import { normalizeSourceRef } from "../contracts/source-ref";

export type ResearchSurface = "deck" | "canvas";

export interface MaterialResearchFinding {
  kind: "fact" | "case" | "visual" | "lesson" | "other";
  question: string;
  finding: string;
  source: string;
  materialIds: string[];
  researchId?: string;
  runId?: string;
}

export interface MaterialResearchOperation {
  op: "add_research";
  findings: MaterialResearchFinding[];
}

interface LedgerEntry {
  key: string;
  operation: MaterialResearchOperation;
  synced: Set<ResearchSurface>;
}

const MAX_SESSIONS = 200;
const MAX_ENTRIES_PER_SESSION = 30;
const ledger = new Map<string, LedgerEntry[]>();

function trimText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizeFinding(finding: MaterialResearchFinding): MaterialResearchFinding | null {
  const text = trimText(finding.finding, 800);
  const source = trimText(finding.source, 500) || "用户提供";
  const materialIds = [...new Set(finding.materialIds.filter((id) => typeof id === "string" && id.trim()))].slice(0, 12);
  if (!text || materialIds.length === 0) return null;
  return {
    kind: ["fact", "case", "visual", "lesson", "other"].includes(finding.kind) ? finding.kind : "other",
    question: trimText(finding.question, 300),
    finding: text,
    source,
    materialIds,
    ...(typeof finding.researchId === "string" && finding.researchId.trim() ? { researchId: finding.researchId.trim().slice(0, 240) } : {}),
    ...(typeof finding.runId === "string" && finding.runId.trim() ? { runId: finding.runId.trim().slice(0, 240) } : {}),
  };
}

function entryKey(operation: MaterialResearchOperation): string {
  return operation.findings
    .map((item) => JSON.stringify(item.researchId ? [item.researchId, [...item.materialIds].sort()] : [item.source, [...item.materialIds].sort(), item.finding]))
    .sort()
    .join("\n");
}

/** 记录一次材料研究，返回可直接交给 deck/canvas apply 的 add_research 操作。 */
export function rememberMaterialResearch(
  sessionId: string,
  findings: readonly MaterialResearchFinding[],
): MaterialResearchOperation | null {
  if (!sessionId) return null;
  const normalized = findings.map(normalizeFinding).filter((item): item is MaterialResearchFinding => Boolean(item));
  if (normalized.length === 0) return null;
  const operation: MaterialResearchOperation = { op: "add_research", findings: normalized };
  const key = entryKey(operation);
  let entries = ledger.get(sessionId) ?? [];
  const existing = entries.find((entry) => entry.key === key);
  if (!existing) {
    entries = [...entries, { key, operation, synced: new Set<ResearchSurface>() }]
      .slice(-MAX_ENTRIES_PER_SESSION);
  }
  ledger.set(sessionId, entries);
  if (ledger.size > MAX_SESSIONS) {
    const oldest = ledger.keys().next().value;
    if (typeof oldest === "string" && oldest !== sessionId) ledger.delete(oldest);
  }
  return operation;
}

/** 取某面板尚未写入 runbook 的研究记录；同一会话可分别同步到演示和画布。 */
export function pendingMaterialResearch(
  sessionId: string,
  surface: ResearchSurface,
): MaterialResearchOperation | null {
  const entries = ledger.get(sessionId) ?? [];
  const inMemory = entries.filter((entry) => !entry.synced.has(surface)).flatMap((entry) => entry.operation.findings);
  const known = new Set(entries.flatMap((entry) => entry.operation.findings.map((item) => item.researchId)));
  const recovered = graphEnabled() ? listObjects(sessionId, { type: "research", limit: 30 }).reverse().flatMap((object) => {
    const { findings, runId, syncedSurfaces } = object.metadata;
    if (!Array.isArray(findings) || typeof runId !== "string" || known.has(object.id)
      || (Array.isArray(syncedSurfaces) && syncedSurfaces.includes(surface))) return [];
    return findings.flatMap((entry) => {
      if (!entry || typeof entry !== "object" || !Array.isArray(entry.materialIds)) return [];
      const source = normalizeSourceRef(entry.source);
      const materialIds = entry.materialIds.filter((id: unknown) => typeof id === "string" && getMaterial(id, sessionId));
      const finding = normalizeFinding({ ...entry, source: source?.trust === "verified" ? source.value : "用户提供",
        researchId: object.id, runId, materialIds });
      return finding ? [finding] : [];
    });
  }) : [];
  const pending = [...recovered, ...inMemory];
  const first = pending[0];
  const findings = first?.researchId ? pending.filter((item) => item.researchId === first.researchId).slice(0, 10) : pending.slice(0, 1);
  return findings.length > 0 ? { op: "add_research", findings } : null;
}

/** 面板成功写入后标记对应记录，避免每次工具调用都重复增加 research。 */
export function acknowledgeMaterialResearch(sessionId: string, surface: ResearchSurface, operation: MaterialResearchOperation): void {
  const ids = new Set(operation.findings.map((item) => item.researchId).filter((id): id is string => Boolean(id)));
  for (const entry of ledger.get(sessionId) ?? []) {
    if (entry.operation.findings.some((item) => item.researchId ? ids.has(item.researchId) : entry.key === entryKey(operation))) entry.synced.add(surface);
  }
  if (!graphEnabled()) return;
  for (const id of ids) {
    const object = getObject(id);
    if (!object || object.sessionId !== sessionId || !Array.isArray(object.metadata.findings)) continue;
    const syncedSurfaces = [...new Set([...(Array.isArray(object.metadata.syncedSurfaces) ? object.metadata.syncedSurfaces : []), surface])];
    putObject({ ...object, metadata: { ...object.metadata, syncedSurfaces } });
  }
}

/** 会话结束时释放内存账本。 */
export function clearMaterialResearch(sessionId: string): void {
  if (sessionId) ledger.delete(sessionId);
}
