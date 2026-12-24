import { graphEnabled } from "../runtime/graph-mode";
import { getObject, putObject, putObjectLink } from "../store/object-store";
import { artifactManifestOf } from "./artifact-manifest";
import type { ResearchResult } from "./research-record";
import { toolRunId } from "../store/run-store";

export interface ToolObjectSummary {
  id: string;
  kind: string;
  title: string;
  revision: number;
  type?: string;
}

export function objectSummary(id: string): ToolObjectSummary | null {
  if (!graphEnabled()) return null;
  try {
    const object = getObject(id);
    if (!object) return null;
    return {
      id: object.id,
      kind: object.kind,
      title: object.title,
      revision: object.revision,
      ...(object.type ? { type: object.type } : {}),
    };
  } catch (error) {
    console.warn(`[object-graph] receipt lookup failed (${id}): ${String(error)}`);
    return null;
  }
}

export function toolReceipt(ids: string[], materialIds: string[] = []) {
  const summaries = ids.map(objectSummary).filter((item): item is ToolObjectSummary => item !== null);
  return {
    ...(materialIds.length ? { materialIds: [...new Set(materialIds)] } : {}),
    ...(summaries.length ? { objectIds: summaries.map((item) => item.id), objectSummaries: summaries } : {}),
  };
}

export function materialReceipt(rows: readonly { id: string; kind: string; title: string }[]) {
  if (!graphEnabled()) return { materialIds: rows.map((row) => row.id) };
  const summaries = rows.map((row) => ({ id: row.id, kind: "material", type: "material", title: row.title, revision: 0 }));
  return { materialIds: rows.map((row) => row.id), objectIds: summaries.map((item) => item.id), objectSummaries: summaries };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function documentReceipt(sessionId: string, kind: "deck" | "canvas", value: unknown, callId?: string, objectId = `${kind}:${sessionId}`) {
  if (!graphEnabled()) return {};
  const result = record(value);
  const snapshot = record(result[kind] ?? result.project ?? result.summary ?? value);
  const existing = objectSummary(objectId);
  const revision = Number(result.revision ?? snapshot.revision ?? 0) || 0;
  const summary: ToolObjectSummary = existing && existing.revision === revision ? existing : {
    id: objectId, kind, type: kind,
    title: String(snapshot.title ?? snapshot.name ?? result.title ?? result.name ?? existing?.title ?? kind).slice(0, 240),
    revision,
  };
  const runId = callId ? toolRunId(sessionId, callId) : typeof result.runId === "string" ? result.runId : undefined;
  const manifest = artifactManifestOf({ objectId: summary.id, objectType: kind, revision, payload: value, runId });
  return {
    objectIds: [summary.id],
    objectSummaries: [summary],
    ...(manifest.materialIds.length ? { materialIds: manifest.materialIds } : {}),
    ...(manifest.researchId ? { researchId: manifest.researchId } : {}),
    ...(runId ? { runId } : {}),
    artifactManifest: manifest,
  };
}

export function researchSourceRefs(findings: ResearchResult["findings"]) {
  const seen = new Set<string>();
  return findings.map(({ source }) => source).filter((source) => {
    const key = `${source.kind}:${source.kind === "url" ? source.value : source.id ?? source.uri ?? source.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function researchReceipt(id: string, sessionId: string, title: string,
  materials: readonly { id: string; title: string; kind: string }[], newMaterialIds: string[], runId?: string, result?: ResearchResult) {
  indexResearchReceipt({ id, sessionId, title, summary: `${materials.length} materials`, materialIds: materials.map((row) => row.id), newMaterialIds, runId, result });
  const sourceRefs = graphEnabled() && result ? result.sourceRefs ?? researchSourceRefs(result.findings) : [];
  const receipt = { ...materialReceipt(materials), ...(sourceRefs.length ? { sourceRefs } : {}) };
  const research = objectSummary(id);
  return research ? { ...receipt, researchId: id, ...(runId ? { runId } : {}), objectIds: [research.id, ...(receipt.objectIds ?? [])],
    objectSummaries: [research, ...(receipt.objectSummaries ?? [])] } : { ...receipt, researchId: id, ...(runId ? { runId } : {}) };
}

export function indexResearchReceipt(input: {
  id: string;
  sessionId: string;
  title: string;
  summary: string;
  materialIds: string[];
  newMaterialIds: string[];
  runId?: string;
  result?: ResearchResult;
}) {
  if (!graphEnabled()) return;
  try {
    const previous = getObject(input.id);
    const previousNewIds = Array.isArray(previous?.metadata.newMaterialIds) ? previous.metadata.newMaterialIds : [];
    const newMaterialIds = [...new Set([...previousNewIds.filter((id): id is string => typeof id === "string"), ...input.newMaterialIds])];
    putObject({ id: input.id, kind: "research", sessionId: input.sessionId, title: input.title,
      summary: input.summary, revision: previous?.revision ?? 0, status: input.result?.status ?? previous?.status,
      metadata: { ...previous?.metadata, ...input.result, researchId: input.id,
        ...(input.result ? { sourceRefs: input.result.sourceRefs ?? researchSourceRefs(input.result.findings) } : {}),
        materialIds: input.materialIds, newMaterialIds, ...(input.runId ? { runId: input.runId } : {}) } });
    for (const materialId of input.materialIds) {
      const material = getObject(materialId);
      if (!material || material.sessionId !== input.sessionId) continue;
      putObjectLink({ fromObjectId: input.id, toObjectId: materialId, kind: "uses_material", sessionId: input.sessionId, ...(input.runId ? { runId: input.runId } : {}) });
      if (newMaterialIds.includes(materialId)) {
        putObjectLink({ fromObjectId: materialId, toObjectId: input.id, kind: "produced_by", sessionId: input.sessionId, ...(input.runId ? { runId: input.runId } : {}) });
      } else {
        putObjectLink({ fromObjectId: input.id, toObjectId: materialId, kind: "derived_from", sessionId: input.sessionId, ...(input.runId ? { runId: input.runId } : {}) });
      }
    }
  } catch (error) {
    console.warn(`[object-graph] research receipt write failed (${input.id}): ${String(error)}`);
  }
}
