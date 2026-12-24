export type SourceRefKind = "url" | "file" | "session" | "message" | "material" | "object";
export type SourceTrust = "user" | "verified" | "unverified";

export interface SourceRef {
  kind: SourceRefKind;
  value: string;
  title?: string;
  retrievedAt?: number;
  trust?: SourceTrust;
  id?: string;
  uri?: string;
  label?: string;
  sessionId?: string;
  scope?: "session" | "global";
}

export function normalizeSourceRef(value: unknown): SourceRef | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const kinds: SourceRefKind[] = ["url", "file", "session", "message", "material", "object"];
  if (typeof input.kind !== "string" || !kinds.includes(input.kind as SourceRefKind)) return null;
  const ref: SourceRef = { kind: input.kind as SourceRefKind, value: typeof input.value === "string" ? input.value : String(input.uri ?? input.id ?? "") };
  for (const key of ["title", "id", "uri", "label", "sessionId"] as const) {
    if (typeof input[key] === "string" && input[key]) ref[key] = input[key];
  }
  if (typeof input.retrievedAt === "number" && Number.isFinite(input.retrievedAt)) ref.retrievedAt = input.retrievedAt;
  if (input.trust === "user" || input.trust === "verified" || input.trust === "unverified") ref.trust = input.trust;
  if (input.scope === "session" || input.scope === "global") ref.scope = input.scope;
  return ref;
}

export function sourceRefKey(ref: SourceRef | null | undefined): string { return ref ? JSON.stringify(ref) : ""; }
