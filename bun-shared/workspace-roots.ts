import * as fs from "node:fs";

export interface WorkspaceRoot {
  id: string;
  label: string;
  path: string;
  realpath: string;
  created_at: number;
  last_used_at: number;
}

function isRoot(value: unknown): value is WorkspaceRoot {
  if (!value || typeof value !== "object") return false;
  const root = value as Partial<WorkspaceRoot>;
  return typeof root.id === "string" && root.id.length > 0 && root.id.length <= 80
    && typeof root.label === "string" && root.label.length > 0 && root.label.length <= 240
    && typeof root.path === "string" && root.path.length > 0
    && typeof root.realpath === "string" && root.realpath.length > 0
    && typeof root.created_at === "number" && Number.isFinite(root.created_at)
    && typeof root.last_used_at === "number" && Number.isFinite(root.last_used_at);
}

export function readWorkspaceRoots(storePath: string): WorkspaceRoot[] {
  try {
    const raw = fs.readFileSync(storePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return [];
    const roots = (parsed as { roots?: unknown }).roots;
    if (!Array.isArray(roots)) return [];
    return roots.filter(isRoot).slice(0, 64);
  } catch {
    return [];
  }
}
