export const AGENT_RUN_KINDS = ["research", "deck", "canvas", "memory", "export", "sync", "task"] as const;
export type AgentRunKind = typeof AGENT_RUN_KINDS[number];
export const AGENT_RUN_STATES = ["queued", "running", "waiting_network", "waiting_user", "committing", "succeeded", "failed", "cancelled"] as const;
export type AgentRunState = typeof AGENT_RUN_STATES[number];
export type AgentRunStatus = AgentRunState;

export interface AgentRun {
  id: string;
  runId: string;
  sessionId: string;
  kind: AgentRunKind;
  state: AgentRunState;
  status: AgentRunState;
  title: string;
  summary: string;
  inputRef: string | null;
  outputRef: string | null;
  error: string | null;
  materialIds: string[];
  objectIds: string[];
  receipt: Record<string, unknown> | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface CreateAgentRunInput {
  id?: string;
  runId?: string;
  sessionId: string;
  kind?: AgentRunKind;
  state?: AgentRunState;
  title?: string;
  summary?: string;
  inputRef?: string | null;
  materialIds?: string[];
  objectIds?: string[];
  receipt?: Record<string, unknown> | null;
}

export interface UpdateAgentRunInput {
  state?: AgentRunState;
  status?: AgentRunState;
  summary?: string;
  outputRef?: string | null;
  error?: string | null;
  materialIds?: string[];
  objectIds?: string[];
  receipt?: Record<string, unknown> | null;
}

export const RUN_TRANSITIONS: Readonly<Record<AgentRunState, readonly AgentRunState[]>> = {
  queued: ["running", "waiting_network", "waiting_user", "failed", "cancelled"],
  running: ["waiting_network", "waiting_user", "committing", "succeeded", "failed", "cancelled"],
  waiting_network: ["running", "failed", "cancelled"],
  waiting_user: ["running", "failed", "cancelled"],
  committing: ["succeeded", "failed", "cancelled"],
  succeeded: [],
  failed: [],
  cancelled: [],
};

export function canTransitionRun(from: AgentRunState, to: AgentRunState): boolean {
  return from === to || RUN_TRANSITIONS[from].includes(to);
}
