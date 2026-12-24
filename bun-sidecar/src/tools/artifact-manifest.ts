import { normalizeSourceRef, type SourceRef } from "../contracts/source-ref";

export interface ArtifactManifest {
  objectId: string;
  objectType: "deck" | "canvas";
  revision: number;
  researchId?: string;
  materialIds: string[];
  sourceRefs: SourceRef[];
  runId: string;
  reviewed: boolean;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function strings(value: unknown, max = 50): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).map((item) => item.trim()))].slice(0, max)
    : [];
}

export function artifactManifestOf(input: {
  objectId: string;
  objectType: "deck" | "canvas";
  revision: number;
  payload: unknown;
  runId?: string;
}): ArtifactManifest {
  const materialIds = new Set<string>();
  const sourceRefs = new Map<string, SourceRef>();
  let researchId: string | undefined;
  let runId = input.runId ?? "";
  let reviewed = false;
  const walk = (value: unknown, depth: number) => {
    if (depth > 10 || value == null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    const row = record(value);
    for (const id of strings(row.materialIds)) materialIds.add(id);
    for (const id of strings(row.researchMaterialIds)) materialIds.add(id);
    if (typeof row.materialId === "string" && row.materialId.trim()) materialIds.add(row.materialId.trim());
    if (typeof row.researchId === "string" && row.researchId.trim()) researchId = row.researchId.trim();
    if (!runId && typeof row.runId === "string" && row.runId.trim()) runId = row.runId.trim();
    if (typeof row.reviewedRevision === "number" && row.reviewedRevision === input.revision) reviewed = true;
    const structured = normalizeSourceRef(row.sourceRef ?? row.source);
    const raw = typeof row.finding === "string" && typeof row.source === "string" ? row.source.trim().slice(0, 500) : "";
    const source = structured ?? (raw ? { kind: /^https?:\/\//i.test(raw) ? "url" : "material", value: raw, trust: "unverified" } as const : null);
    if (source?.value && source.value.length <= 500 && !/^data:/i.test(source.value) && sourceRefs.size < 50) {
      sourceRefs.set(`${source.kind}:${source.value}`, source);
    }
    for (const [key, child] of Object.entries(row)) {
      if (!['content', 'data', 'dataUrl', 'src'].includes(key)) walk(child, depth + 1);
    }
  };
  walk(input.payload, 0);
  return {
    objectId: input.objectId,
    objectType: input.objectType,
    revision: Math.max(0, Math.floor(input.revision)),
    ...(researchId ? { researchId } : {}),
    materialIds: [...materialIds].slice(0, 50),
    sourceRefs: [...sourceRefs.values()],
    runId,
    reviewed,
  };
}
