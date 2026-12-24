import type { MaxmaObjectKind, PutObjectInput } from "../contracts/maxma-object";
import type { SourceRef } from "../contracts/source-ref";
import type { MaterialIndex } from "./agent-store";
import { openAgentStoreDb } from "./agent-store";
import { getObject, graphEnabled, isObjectTombstoned, putObject, putObjectLink } from "./object-store";
import { sqliteAll, sqliteGet } from "./sqlite-statements";

export interface ObjectSummaryInput {
  id: string; sessionId?: string | null; title?: string; summary?: string; sourceRef?: SourceRef | null;
  metadata?: Record<string, unknown>; updatedAt?: number; revision?: number;
}
function index(type: MaxmaObjectKind, input: ObjectSummaryInput) {
  return putObject({ ...input, type: type as PutObjectInput["type"], kind: type });
}
export const materialObjectAdapter = (input: ObjectSummaryInput) => index("material", input);
export const deckObjectAdapter = (input: ObjectSummaryInput) => index("deck", input);
export const canvasObjectAdapter = (input: ObjectSummaryInput) => index("canvas", input);
export const runbookObjectAdapter = (input: ObjectSummaryInput) => index("task", input);
export function memoryObjectAdapter(input: ObjectSummaryInput & { scope?: "session" | "global" }) {
  return index("memory", { ...input, sessionId: input.scope === "global" ? null : input.sessionId ?? null,
    metadata: { ...input.metadata, scope: input.scope ?? "session" } });
}

export function syncMaterialObject(material: MaterialIndex) {
  if (!graphEnabled()) return null;
  return materialObjectAdapter({ id: material.id, sessionId: material.sessionId, title: material.title, summary: material.summary,
    sourceRef: material.source ? { kind: "material", value: material.source, title: material.title, trust: "unverified" } : null,
    updatedAt: material.createdAt, metadata: { materialKind: material.kind, bytes: material.bytes } });
}

function collectReferences(value: unknown): { materialIds: Set<string>; runbookIds: Set<string> } {
  const materialIds = new Set<string>(); const runbookIds = new Set<string>();
  const addList = (candidate: unknown, target: Set<string>) => {
    if (Array.isArray(candidate)) for (const id of candidate) if (typeof id === "string" && id) target.add(id);
  };
  const walk = (node: unknown, depth: number) => {
    if (depth > 9 || !node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach((item) => walk(item, depth + 1)); return; }
    const row = node as Record<string, unknown>;
    for (const key of ["materialId", "material_id"]) if (typeof row[key] === "string") materialIds.add(row[key] as string);
    addList(row.materialIds, materialIds); addList(row.researchMaterialIds, materialIds);
    for (const key of ["runbookId", "taskId"]) if (typeof row[key] === "string") runbookIds.add(row[key] as string);
    for (const [key, child] of Object.entries(row)) if (key !== "content" && key !== "data" && key !== "runbook") walk(child, depth + 1);
  };
  walk(value, 0);
  return { materialIds, runbookIds };
}

export function syncDocumentObject(input: { id: string; kind: "deck" | "canvas"; sessionId: string; revision: number; updatedAt: number; payload: Record<string, unknown> }) {
  if (!graphEnabled()) return null;
  const existing = getObject(input.id);
  if (existing && existing.revision > input.revision) return existing;
  const type = input.kind;
  const title = input.payload.title ?? input.payload.name;
  const object = index(type, { id: input.id, sessionId: input.sessionId, title: typeof title === "string" ? title : type,
    summary: `${type} revision ${input.revision}`, revision: input.revision, updatedAt: input.updatedAt, metadata: { revision: input.revision } });
  const refs = collectReferences(input.payload);
  const runbook = input.payload.runbook && typeof input.payload.runbook === "object" ? input.payload.runbook as Record<string, unknown> : null;
  const findings = runbook && Array.isArray(runbook.research) ? runbook.research.slice(0, 50) : [];
  for (const id of collectReferences(findings).materialIds) refs.materialIds.add(id);
  const db = openAgentStoreDb();
  for (const id of refs.materialIds) {
    if (getObject(id)) continue;
    const material = sqliteGet<MaterialIndex>(db, "SELECT id,session_id AS sessionId,kind,title,summary,source,bytes,created_at AS createdAt FROM materials WHERE id=? AND session_id=?", id, input.sessionId);
    if (material && !isObjectTombstoned(id, input.sessionId)) syncMaterialObject(material);
  }
  db.run("DELETE FROM object_links WHERE session_id=? AND from_object_id=? AND kind='uses_material'", [input.sessionId, input.id]);
  let taskId: string | null = null;
  if (runbook) {
    taskId = `${input.id}:runbook`;
    const previous = getObject(taskId);
    if (!previous || previous.revision <= input.revision) {
      index("task", { id: taskId, sessionId: input.sessionId, title: `${object.title} runbook`, revision: input.revision,
        updatedAt: input.updatedAt, metadata: { parentId: input.id } });
    }
    refs.runbookIds.add(taskId);
  }
  const linked = new Set<string>();
  const link = (targetId: string, relation: "uses_material" | "produced_by", metadata: Record<string, unknown>) => {
    const target = getObject(targetId);
    if (!target || target.sessionId !== input.sessionId || (relation === "uses_material" && target.type !== "material") || linked.has(`${relation}:${targetId}`)) return;
    putObjectLink({ sessionId: input.sessionId, fromId: relation === "produced_by" ? targetId : object.id,
      toId: relation === "produced_by" ? object.id : targetId, relation, metadata });
    linked.add(`${relation}:${targetId}`);
  };
  for (const id of refs.materialIds) link(id, "uses_material", { revision: input.revision });
  for (const id of refs.runbookIds) link(id, "produced_by", { revision: input.revision });

  const researchIdOf = (finding: unknown, position: number) => {
    const row = finding && typeof finding === "object" ? finding as Record<string, unknown> : {};
    return typeof row.researchId === "string" && row.researchId.trim() ? row.researchId.trim().slice(0, 240) : `${input.id}:research:${position}`;
  };
  const activeResearchIds = new Set(findings.map(researchIdOf));
  const staleParents = [input.id, `${input.id}:runbook`];
  const oldLinks = sqliteAll<{ id: string; to_object_id: string }>(db, `SELECT id, to_object_id FROM object_links
    WHERE session_id=? AND from_object_id IN (?,?) AND to_type='research' AND kind='derived_from'`, input.sessionId, ...staleParents);
  for (const link of oldLinks) if (!activeResearchIds.has(link.to_object_id)) db.run("DELETE FROM object_links WHERE id=?", [link.id]);
  const legacyRows = sqliteAll<{ id: string; revision: number }>(db, `SELECT id, revision FROM objects
    WHERE session_id=? AND type='research' AND substr(id,1,?)=? AND status IS NOT 'superseded'`,
    input.sessionId, `${input.id}:research:`.length, `${input.id}:research:`);
  for (const old of legacyRows) if (!activeResearchIds.has(old.id)) putObject({ id: old.id, type: "research", sessionId: input.sessionId,
    revision: Math.max(input.revision, old.revision), status: "superseded", title: "Superseded research", summary: "", updatedAt: input.updatedAt, metadata: { parentId: input.id } });
  findings.forEach((finding, position) => {
    if (!finding || typeof finding !== "object") return;
    const row = finding as Record<string, unknown>;
    const researchId = researchIdOf(row, position);
    const source = typeof row.source === "string" ? row.source : "";
    const existing = getObject(researchId);
    if (existing && (existing.sessionId !== input.sessionId || existing.type !== "research")) return;
    const formal = Boolean(existing?.metadata.researchId && Array.isArray(existing.metadata.findings));
    const research = existing && (formal || (existing.revision > input.revision && existing.status !== "superseded")) ? existing : index("research", { id: researchId, sessionId: input.sessionId,
      title: typeof row.question === "string" ? row.question : `Research ${position + 1}`,
      summary: typeof row.finding === "string" ? row.finding : "", revision: Math.max(input.revision, existing?.revision ?? 0), updatedAt: input.updatedAt,
      sourceRef: source ? { kind: /^https?:/i.test(source) ? "url" : "material", value: source, trust: "unverified" } : null,
      metadata: { parentId: taskId ?? input.id, findingKind: row.kind ?? "other",
        ...(typeof row.researchId === "string" ? { researchId: row.researchId } : {}),
        ...(typeof row.runId === "string" ? { runId: row.runId } : {}) } });
    const findingRunId = typeof row.runId === "string" ? row.runId : undefined;
    putObjectLink({ sessionId: input.sessionId, fromId: object.id, toId: research.id, relation: "derived_from", ...(findingRunId ? { runId: findingRunId } : {}), metadata: { revision: input.revision } });
    if (taskId) putObjectLink({ sessionId: input.sessionId, fromId: taskId, toId: research.id, relation: "derived_from", ...(findingRunId ? { runId: findingRunId } : {}), metadata: { revision: input.revision } });
    if (formal) return;
    const findingRefs = collectReferences(row).materialIds;
    for (const materialId of findingRefs) {
      const material = getObject(materialId);
      if (material?.sessionId === input.sessionId && material.type === "material") {
        putObjectLink({ sessionId: input.sessionId, fromId: research.id, toId: materialId, relation: "derived_from",
          ...(findingRunId ? { runId: findingRunId } : {}), metadata: { revision: input.revision, researchIndex: position } });
      }
    }
  });

  if (input.kind === "deck" && Array.isArray(input.payload.slides)) {
    const pagesByMaterial = new Map<string, string[]>();
    input.payload.slides.forEach((page, position) => {
      const row = page && typeof page === "object" ? page as Record<string, unknown> : {};
      const pageId = typeof row.id === "string" ? row.id : `page-${position + 1}`;
      for (const id of collectReferences(row).materialIds) {
        const pages = pagesByMaterial.get(id) ?? [];
        pages.push(pageId);
        pagesByMaterial.set(id, pages);
      }
    });
    for (const [id, slideIds] of pagesByMaterial) {
      if (!linked.has(`uses_material:${id}`)) continue;
      putObjectLink({ sessionId: input.sessionId, fromId: object.id, toId: id, relation: "uses_material",
        metadata: { revision: input.revision, slideIds } });
    }
  }
  return object;
}
