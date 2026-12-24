import { randomUUID } from "node:crypto";
import type { PiSessionRecord } from "../../../bun-sidecar/src/kernel/bridge-pi";
import { getTaskBriefState, getTurnState } from "../routes/chat/turn-state";
import { createAgentRun, getAgentRun, toolRunId, updateAgentRun } from "../../../bun-sidecar/src/store/run-store";
import { workbenchPresenceStore } from "./workbench-presence";

export const RUNTIME_PROTOCOL_VERSION = 1;
const MAX_EVENTS = 256;
const MAX_PAYLOAD_BYTES = 4096;
const MAX_EVENT_BYTES = 512 * 1024;

export type SessionRuntimeStatus = "starting" | "ready" | "busy" | "waiting_user" | "recovering" | "failed" | "stopped";

export interface RuntimeError {
  code: string;
  message: string;
  retryable: boolean;
}

export interface RuntimeEventEnvelope {
  protocolVersion: number;
  eventEpoch: string;
  eventId: string;
  sessionId: string;
  runId?: string;
  seq: number;
  type: string;
  emittedAt: number;
  payload: unknown;
}

interface RuntimeRecord {
  sessionId: string;
  epoch: string;
  seq: number;
  revision: number;
  lastHeartbeatAt: number;
  lastError?: RuntimeError;
  events: RuntimeEventEnvelope[];
  eventBytes: number;
}

const TOOL_LIFECYCLE_EVENTS = new Set(["tool_start", "tool_end", "tool_error"]);
const TERMINAL_RUN_STATES = new Set(["succeeded", "failed", "cancelled"]);

function stringIds(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && Boolean(id.trim())))].slice(0, 50) : [];
}

function persistRunReceipt(sessionId: string, callId: string, eventType: string, payload: Record<string, unknown>): string {
  const id = toolRunId(sessionId, callId);
  const rawToolData = payload.tool_data && typeof payload.tool_data === "object" && !Array.isArray(payload.tool_data)
    ? payload.tool_data as Record<string, unknown>
    : {};
  const materialIds = stringIds(rawToolData.materialIds ?? rawToolData.material_ids);
  const objectIds = stringIds(rawToolData.objectIds ?? rawToolData.object_ids);
  // 自定义工具常以 { ok:false } 文本返回业务失败（Pi isError 仍为 false），details 已补 ok:false 时据此标 failed。
  const toolDataFailed = rawToolData.ok === false || typeof rawToolData.failureKind === "string";
  const failed = eventType === "tool_error" || payload.is_error === true || (eventType === "tool_end" && toolDataFailed);
  const failureKind = typeof rawToolData.failureKind === "string" ? rawToolData.failureKind.slice(0, 40) : undefined;
  const failureText = typeof payload.error === "string" ? payload.error
    : typeof rawToolData.error === "string" ? rawToolData.error
      : failed ? "Tool reported ok:false" : undefined;
  const receipt = {
    runId: id,
    ...(typeof payload.tool_name === "string" ? { toolName: payload.tool_name.slice(0, 120) } : {}),
    ...(typeof rawToolData.researchId === "string" ? { researchId: rawToolData.researchId.slice(0, 240) }
      : typeof payload.output === "string" ? { output: payload.output.slice(0, 800) } : {}),
    ...(failureText ? { error: failureText.slice(0, 800) } : {}),
    ...(failureKind ? { failureKind } : {}),
    ...(typeof payload.elapsed === "number" && Number.isFinite(payload.elapsed) ? { elapsed: payload.elapsed } : {}),
    ...(materialIds.length ? { materialIds } : {}),
    ...(objectIds.length ? { objectIds } : {}),
  };
  const existing = getAgentRun(id);
  if (!existing) {
    const terminal = eventType !== "tool_start";
    createAgentRun({ id, runId: id, sessionId, kind: payload.tool_name === "material_research" ? "research" : "task",
      state: terminal ? failed ? "failed" : "succeeded" : "running",
      title: typeof payload.tool_name === "string" ? payload.tool_name : "Agent tool run", materialIds, objectIds });
    updateAgentRun(id, {
      ...(failed && failureText ? { error: failureText.slice(0, 800) } : {}),
      materialIds, objectIds, receipt,
    }, sessionId);
    return id;
  }
  if (existing.sessionId !== sessionId || TERMINAL_RUN_STATES.has(existing.state)) return id;
  if (eventType === "tool_start") return id;
  updateAgentRun(id, {
    state: failed ? "failed" : "succeeded",
    ...(failed && failureText ? { error: failureText.slice(0, 800) } : {}),
    materialIds: [...existing.materialIds, ...materialIds], objectIds: [...existing.objectIds, ...objectIds], receipt,
  }, sessionId);
  return id;
}

function projectToolLifecyclePayload(payload: Record<string, unknown>, runId: string): Record<string, unknown> {
  const rawToolData = payload.tool_data && typeof payload.tool_data === "object" && !Array.isArray(payload.tool_data)
    ? payload.tool_data as Record<string, unknown>
    : undefined;
  if (!rawToolData) return { ...payload, run_id: runId };
  const materialIds = stringIds(rawToolData.materialIds ?? rawToolData.material_ids);
  const objectIds = stringIds(rawToolData.objectIds ?? rawToolData.object_ids);
  return {
    ...payload,
    run_id: runId,
    tool_data: {
      ...rawToolData,
      runId,
      ...(materialIds.length ? { materialIds } : {}),
      ...(objectIds.length ? { objectIds } : {}),
    },
  };
}

function projectPayload(payload: unknown): unknown {
  if (payload == null) return null;
  try {
    const encoded = JSON.stringify(payload);
    if (encoded && Buffer.byteLength(encoded) <= MAX_PAYLOAD_BYTES) return JSON.parse(encoded);
  } catch { /* A non-serializable payload is represented by the compact projection below. */ }
  // 即使 output 很长，也必须保留 runId 和对象引用，任务中心才能把 WS 回执与运行记录关联起来。
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if (typeof record.run_id === "string" && record.run_id) {
      const rawToolData = record.tool_data && typeof record.tool_data === "object" && !Array.isArray(record.tool_data)
        ? record.tool_data as Record<string, unknown>
        : {};
      const materialIds = stringIds(rawToolData.materialIds ?? rawToolData.material_ids);
      const objectIds = stringIds(rawToolData.objectIds ?? rawToolData.object_ids);
      return {
        run_id: record.run_id,
        ...(typeof record.tool_call_id === "string" ? { tool_call_id: record.tool_call_id } : {}),
        ...(typeof record.tool_name === "string" ? { tool_name: record.tool_name.slice(0, 120) } : {}),
        tool_data: {
          runId: record.run_id,
          ...(typeof rawToolData.researchId === "string" ? { researchId: rawToolData.researchId.slice(0, 240) } : {}),
          ...(materialIds.length ? { materialIds } : {}),
          ...(objectIds.length ? { objectIds } : {}),
        },
        truncated: true,
      };
    }
  }
  return { truncated: true };
}

export function runtimeV2Mode(): "off" | "shadow" | "on" {
  const mode = process.env.MAXMA_RUNTIME_V2;
  return mode === "off" || mode === "shadow" ? mode : "on";
}

export class SessionRuntimeRegistry {
  private readonly states = new Map<string, { owner: WeakRef<PiSessionRecord>; state: RuntimeRecord }>();

  constructor(private readonly sessions: Map<string, PiSessionRecord>) {}

  private lookup(sessionId: string) {
    if (runtimeV2Mode() === "off") return;
    const record = this.sessions.get(sessionId);
    if (!record) return;
    const entry = this.states.get(sessionId);
    let state = entry?.state;
    if (!state || entry?.owner.deref() !== record) {
      state = {
        sessionId,
        epoch: randomUUID(),
        seq: 0,
        revision: 0,
        lastHeartbeatAt: Date.now(),
        events: [],
        eventBytes: 0,
      };
      this.states.set(sessionId, { owner: new WeakRef(record), state });
    }
    return { record, state };
  }

  recordEvent(sessionId: string, event: { type: string; payload?: unknown }): RuntimeEventEnvelope | undefined {
    const entry = this.lookup(sessionId);
    if (!entry) return;
    const { state } = entry;
    const seq = ++state.seq;
    state.revision++;
    state.lastHeartbeatAt = Date.now();
    const payload = event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
      ? event.payload as Record<string, unknown>
      : {};
    const callId = typeof payload.run_id === "string" && payload.run_id.trim()
      ? payload.run_id.trim()
      : typeof payload.tool_call_id === "string" && payload.tool_call_id.trim() ? payload.tool_call_id.trim() : undefined;
    const run = TOOL_LIFECYCLE_EVENTS.has(event.type) && callId
      ? persistRunReceipt(sessionId, callId, event.type, payload)
      : typeof payload.turn_id === "string" ? payload.turn_id : undefined;
    const envelope: RuntimeEventEnvelope = {
      protocolVersion: RUNTIME_PROTOCOL_VERSION,
      eventEpoch: state.epoch,
      eventId: `${state.epoch}:${seq}`,
      sessionId,
      ...(typeof run === "string" ? { runId: run } : {}),
      seq,
      type: event.type,
      emittedAt: state.lastHeartbeatAt,
      payload: projectPayload(TOOL_LIFECYCLE_EVENTS.has(event.type) && run
        ? projectToolLifecyclePayload(payload, run)
        : event.payload),
    };
    state.events.push(envelope);
    state.eventBytes += Buffer.byteLength(JSON.stringify(envelope));
    while (state.events.length > MAX_EVENTS || state.eventBytes > MAX_EVENT_BYTES) {
      const removed = state.events.shift();
      if (!removed) break;
      state.eventBytes -= Buffer.byteLength(JSON.stringify(removed));
    }
    return envelope;
  }

  getSnapshot(sessionId: string) {
    const entry = this.lookup(sessionId);
    if (!entry) return;
    const { record, state } = entry;
    const brief = getTaskBriefState(sessionId);
    const turn = getTurnState(sessionId);
    const activeRunIds = [...new Set([turn?.turnId, brief?.turnId].filter((id): id is string => !!id))];
    const waiting = record.approvalGate.pendingCount() > 0 || record.extensionUi.pendingCount() > 0 || (brief && !brief.busy);
    const busy = activeRunIds.length > 0 || record.session.isStreaming || record.session.isBashRunning || record.currentGuard;
    const status: SessionRuntimeStatus = state.lastError ? "failed" : waiting ? "waiting_user" : busy ? "busy" : "ready";
    return {
      sessionId,
      status,
      workerId: `worker:${sessionId}`,
      cwd: record.cwd ?? "",
      protocolVersion: RUNTIME_PROTOCOL_VERSION,
      revision: state.revision,
      activeRunIds,
      lastHeartbeatAt: state.lastHeartbeatAt,
      eventEpoch: state.epoch,
      eventSeq: state.seq,
      oldestEventSeq: state.events[0]?.seq ?? state.seq + 1,
      ...(state.lastError ? { lastError: state.lastError } : {}),
    };
  }

  getEvents(sessionId: string, after: number, epoch?: string) {
    const entry = this.lookup(sessionId);
    const snapshot = this.getSnapshot(sessionId);
    if (!entry || !snapshot) return;
    const reset = (epoch !== undefined && epoch !== snapshot.eventEpoch) || after > snapshot.eventSeq;
    return {
      snapshot,
      reset,
      truncated: (reset ? 0 : after) < snapshot.oldestEventSeq - 1,
      events: entry.state.events.filter(event => reset || event.seq > after),
    };
  }

  markError(sessionId: string, error: RuntimeError): void {
    const entry = this.lookup(sessionId);
    if (!entry) return;
    entry.state.lastError = error;
    this.touch(sessionId);
  }

  touch(sessionId: string, clearError = false): void {
    const entry = this.lookup(sessionId);
    if (!entry) return;
    const { state } = entry;
    if (clearError) delete state.lastError;
    state.revision++;
    state.lastHeartbeatAt = Date.now();
  }

  clear(sessionId: string): void {
    this.states.delete(sessionId);
    workbenchPresenceStore.clear(sessionId);
  }
}
