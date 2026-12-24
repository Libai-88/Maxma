import type { AgentRun, AgentRunState } from "../contracts/agent-run";

export class RunRegistry {
  private readonly runs = new Map<string, AgentRun>();

  register(run: AgentRun): AgentRun {
    this.runs.set(run.id, { ...run });
    return this.get(run.id)!;
  }

  get(id: string): AgentRun | null {
    const run = this.runs.get(id);
    return run ? { ...run } : null;
  }

  update(id: string, patch: Partial<AgentRun>): AgentRun | null {
    const run = this.runs.get(id);
    if (!run) return null;
    const next = { ...run, ...patch, id: run.id, sessionId: run.sessionId };
    this.runs.set(id, next);
    return { ...next };
  }

  remove(id: string): boolean { return this.runs.delete(id); }
  clearSession(sessionId: string): number {
    let removed = 0;
    for (const [id, run] of this.runs) {
      if (run.sessionId !== sessionId) continue;
      this.runs.delete(id);
      removed += 1;
    }
    return removed;
  }
  list(sessionId?: string, limit = 20): AgentRun[] {
    const bounded = Math.max(1, Math.min(50, Math.floor(limit)));
    return [...this.runs.values()].filter((run) => sessionId === undefined || run.sessionId === sessionId)
      .sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id)).slice(0, bounded).map((run) => ({ ...run }));
  }
  setState(id: string, state: AgentRunState): AgentRun | null { return this.update(id, { state, updatedAt: Date.now() }); }
}

export const runRegistry = new RunRegistry();
