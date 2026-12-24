export interface WorkbenchPresence {
  sessionId: string;
  pane: string | null;
  objectId?: string;
  selectedIds?: string[];
  selectionText?: string;
  updatedAt: number;
}

/** 易失工作台 presence 归一化：selectedIds ≤50、selectionText ≤500 字符，拒绝非法输入。 */
export function normalizeWorkbenchPresence(
  sessionId: string,
  raw: unknown,
  now = Date.now(),
): WorkbenchPresence | null {
  if (!sessionId || !raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const pane = body.pane === null ? null : typeof body.pane === "string" ? body.pane.trim().slice(0, 40) || null : undefined;
  if (pane === undefined && body.pane !== undefined) return null;
  const out: WorkbenchPresence = { sessionId, pane: pane ?? null, updatedAt: now };
  if (typeof body.objectId === "string" && body.objectId.trim()) out.objectId = body.objectId.trim().slice(0, 240);
  if (Array.isArray(body.selectedIds)) {
    out.selectedIds = [...new Set(body.selectedIds
      .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
      .map((item) => item.trim().slice(0, 120)))].slice(0, 50);
  }
  if (typeof body.selectionText === "string" && body.selectionText) out.selectionText = body.selectionText.slice(0, 500);
  return out;
}
