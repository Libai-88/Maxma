import { normalizeWorkbenchPresence, type WorkbenchPresence } from "../../../bun-sidecar/src/contracts/context-presence";

const DEFAULT_PRESENCE_TTL_MS = 5_000;

export function presenceTtlMs(): number {
  const raw = Number(process.env.MAXMA_PRESENCE_TTL_MS);
  return Number.isFinite(raw) && raw >= 50 ? Math.floor(raw) : DEFAULT_PRESENCE_TTL_MS;
}

/** 工作台活动对象/选中态轻量 presence：纯内存易失存储，不落 SQLite，超时自动过期。 */
export class WorkbenchPresenceStore {
  private readonly items = new Map<string, WorkbenchPresence>();

  set(sessionId: string, body: unknown, now = Date.now()): WorkbenchPresence | null {
    const presence = normalizeWorkbenchPresence(sessionId, body, now);
    if (!presence) return null;
    this.items.set(sessionId, presence);
    return presence;
  }

  get(sessionId: string, now = Date.now()): WorkbenchPresence | null {
    const entry = this.items.get(sessionId);
    if (!entry) return null;
    if (now - entry.updatedAt > presenceTtlMs()) {
      this.items.delete(sessionId);
      return null;
    }
    return { ...entry, ...(entry.selectedIds ? { selectedIds: [...entry.selectedIds] } : {}) };
  }

  clear(sessionId: string): void {
    this.items.delete(sessionId);
  }
}

export const workbenchPresenceStore = new WorkbenchPresenceStore();
