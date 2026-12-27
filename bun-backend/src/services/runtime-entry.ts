/**
 * 统一会话运行时入口（R17）：prompt、steer、cancel、session state 与 deck/canvas command
 * 收敛到同一个 `execute` 分派器，返回统一的 `RuntimeCommandReceipt`。
 *
 * 上层 WS 消息分支、REST `/api/runtime/:sessionId/commands`、`/state` 与 `/api/sessions/:id/state`
 * 都经此入口调用；各入口只负责自己的入站协议适配（如 WS 单连接 BUSY 提示、限流），
 * 不再各自拼 `callRpc("prompt" | "steer" | "cancel")` 或内联取消收尾。
 */
import { randomUUID } from "node:crypto";

import type { PiSessionRecord } from "../../../bun-sidecar/src/kernel/bridge-pi";
import { loadDocument } from "../../../bun-sidecar/src/store/doc-store";
import {
  isPluginActiveById,
  pluginIdForDocumentKind,
} from "../../../bun-sidecar/src/plugins/plugin-registry";
import { documentReceipt } from "../../../bun-sidecar/src/tools/tool-receipt";
import { runDeckCommand } from "../../../bun-sidecar/src/tools/deck";
import type { DeckCommandAction } from "../../../bun-sidecar/src/tools/deck-broker";
import { runCanvasCommand } from "../../../bun-sidecar/src/tools/canvas";
import type { ChatWsHub, KernelRpcResult } from "../routes/chat-ws";
import { onKernelEvent } from "../routes/chat/kernel-events";
import {
  deleteTaskBriefState,
  deleteTurnState,
  getTaskBriefState,
  getTurnState,
  setTurnState,
} from "../routes/chat/turn-state";
import { newTurnId } from "../routes/chat-turns";
import { runtimeV2Mode, type RuntimeError, type SessionRuntimeRegistry } from "./session-runtime";
import { applyPromptModelSelection } from "./prompt-model";
import { workbenchPresenceStore } from "./workbench-presence";
import type { WorkbenchPresence } from "../../../bun-sidecar/src/contracts/context-presence";
import { applyWorkerProxyPromptModel, isProcessWorkerMode, isWorkerSessionProxy } from "./session-worker-proxy";

export const RUNTIME_COMMAND_KINDS = [
  "prompt",
  "steer",
  "cancel",
  "session_state",
  "deck_command",
  "canvas_command",
] as const;

export type RuntimeCommandKind = (typeof RUNTIME_COMMAND_KINDS)[number];
export type RuntimeCommandInputKind = RuntimeCommandKind | "surface_command" | "follow_up";

export interface RuntimePromptOptions {
  images?: string[];
  thinking_level?: string;
  provider_id?: string;
  model_name?: string;
}

export interface RuntimeCommandInput {
  kind: RuntimeCommandInputKind;
  sessionId: string;
  message?: string;
  mode?: "steer" | "follow_up";
  turnId?: string;
  clientMsgId?: string;
  /** 内部跳过 BUSY 互斥（默认 false；REST 不开放此参数）。 */
  allowBusy?: boolean;
  options?: RuntimePromptOptions;
  surface?: "deck" | "canvas";
  action?: string;
  args?: Record<string, unknown>;
  timeoutMs?: number;
  runId?: string;
  source?: string;
}

export interface RuntimeCommandReceipt<T = unknown> {
  ok: boolean;
  sessionId: string;
  kind: RuntimeCommandKind;
  commandId: string;
  runId: string;
  changed?: boolean;
  duplicate?: boolean;
  cancelled?: boolean;
  revision?: number;
  result?: T;
  state?: Record<string, unknown>;
  materialIds?: string[];
  sourceRefs?: Array<Record<string, unknown>>;
  error?: RuntimeError;
  completedAt: number;
}

export interface RuntimeEntryDeps {
  sessions: Map<string, PiSessionRecord>;
  seenClientMsgIds?: Map<string, string[]>;
  callRpc: (method: string, params: Record<string, unknown>) => Promise<KernelRpcResult>;
  broadcast: (sessionId: string, event: { type: string; payload?: unknown }) => void;
  /** 面板命令帧出口：默认走 broadcast 直达 WS（前端 sessionConnection 直接处理 deck_command/canvas_command）。 */
  sendEvent?: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void;
  /** 合成 done 等内核事件出口（需要走富化/回合结算时注入；默认退化为原始 broadcast）。 */
  emitKernelEvent?: (sessionId: string, event: { type: string; payload?: Record<string, unknown> }) => void | Promise<void>;
  runtimeRegistry?: SessionRuntimeRegistry;
  isSurfaceEnabled?: (surface: "deck" | "canvas") => boolean;
  /** 可选模型应用（默认走 providers.yaml / 插件渠道解析并 setModel）。 */
  applyPromptModel?: typeof applyPromptModelSelection;
}

const DECK_ACTIONS = new Set(["create", "read", "apply", "export", "import", "render", "icons", "compose-preview", "compose-publish"]);
const CANVAS_ACTIONS = new Set(["read", "apply", "export"]);

export function isRuntimeCommandInputKind(value: unknown): value is RuntimeCommandInputKind {
  return typeof value === "string" && (
    (RUNTIME_COMMAND_KINDS as readonly string[]).includes(value) || value === "surface_command" || value === "follow_up"
  );
}

/** 校验失败/未在运行时对应的 HTTP 状态码，供 REST 与 WS 适配层共用。 */
export function runtimeReceiptHttpStatus(code?: string): 400 | 403 | 404 | 409 | 500 {
  if (code === "INVALID_INPUT" || code === "INVALID_ACTION") return 400;
  if (code === "PLUGIN_DISABLED") return 403;
  if (code === "SESSION_NOT_FOUND") return 404;
  if (code === "NOT_RUNNING" || code === "BUSY") return 409;
  return 500;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function uniqueStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === "string" && Boolean(item.trim())))];
}

function surfaceDocRevision(sessionId: string, surface: "deck" | "canvas", result: Record<string, unknown>): number | undefined {
  const summary = recordOf(result.summary);
  for (const candidate of [result.revision, summary.revision]) {
    if (typeof candidate === "number" && Number.isFinite(candidate)) return candidate;
  }
  try { return loadDocument(sessionId, surface)?.revision; } catch { return undefined; }
}

export class RuntimeCommandEntry {
  private readonly seenIds: Map<string, string[]>;

  constructor(private readonly deps: RuntimeEntryDeps) {
    this.seenIds = deps.seenClientMsgIds ?? new Map<string, string[]>();
  }

  async execute(input: RuntimeCommandInput): Promise<RuntimeCommandReceipt> {
    const sessionId = typeof input?.sessionId === "string" ? input.sessionId.trim() : "";
    const commandId = randomUUID().replace(/-/g, "");
    const canonicalKind = this.canonicalKind(input, sessionId);
    const runId = typeof input?.runId === "string" && input.runId.trim() ? input.runId.trim() : commandId;
    if (!sessionId) {
      return this.finish({ ok: false, sessionId: "", kind: canonicalKind, commandId, runId, error: { code: "INVALID_INPUT", message: "sessionId 不能为空", retryable: false } });
    }
    try {
      switch (canonicalKind) {
        case "prompt": return await this.executePrompt(input, commandId, runId);
        case "steer": return await this.executeSteer(input, commandId);
        case "cancel": return await this.executeCancel(input, commandId);
        case "session_state": return await this.executeSessionState(input, commandId, runId);
        case "deck_command": return await this.executeSurface(input, "deck", commandId, runId);
        case "canvas_command": return await this.executeSurface(input, "canvas", commandId, runId);
      }
    } catch (error) {
      return this.finish({
        ok: false, sessionId, kind: canonicalKind, commandId, runId,
        error: { code: "RUNTIME_COMMAND_FAILED", message: error instanceof Error ? error.message : String(error), retryable: true },
      });
    }
  }

  /** 内部 presence 读取接口（易失状态，不参与 revision 判定，不作为顶层命令 kind）。 */
  getPresence(sessionId: string): WorkbenchPresence | null {
    return workbenchPresenceStore.get(sessionId);
  }

  private canonicalKind(input: RuntimeCommandInput, sessionId: string): RuntimeCommandKind {
    if (input.kind === "surface_command") return input.surface === "canvas" ? "canvas_command" : "deck_command";
    if (input.kind === "follow_up") return "steer";
    if (input.kind === "deck_command" || input.kind === "canvas_command") return input.kind;
    return input.kind ?? "prompt";
  }

  private finish(partial: Omit<RuntimeCommandReceipt, "completedAt">): RuntimeCommandReceipt {
    const receipt: RuntimeCommandReceipt = { ...partial, completedAt: Date.now() };
    this.deps.runtimeRegistry?.recordEvent(receipt.sessionId, {
      type: "runtime_command",
      payload: {
        turn_id: receipt.runId,
        commandId: receipt.commandId,
        kind: receipt.kind,
        ok: receipt.ok,
        ...(receipt.revision !== undefined ? { revision: receipt.revision } : {}),
        ...(receipt.error ? { code: receipt.error.code } : {}),
      },
    });
    return receipt;
  }

  private async executePrompt(input: RuntimeCommandInput, commandId: string, defaultRunId: string): Promise<RuntimeCommandReceipt> {
    const message = typeof input.message === "string" ? input.message.trim() : "";
    if (!message) {
      return this.finish({ ok: false, sessionId: input.sessionId, kind: "prompt", commandId, runId: defaultRunId, error: { code: "INVALID_INPUT", message: "prompt message 不能为空", retryable: false } });
    }
    if (input.clientMsgId) {
      const seen = this.seenIds.get(input.sessionId) ?? [];
      if (seen.includes(input.clientMsgId)) {
        return this.finish({ ok: true, duplicate: true, sessionId: input.sessionId, kind: "prompt", commandId, runId: defaultRunId });
      }
    }
    const record = this.deps.sessions.get(input.sessionId);
    const existingTurn = getTurnState(input.sessionId);
    const ownTurnId = typeof input.turnId === "string" && input.turnId.trim() ? input.turnId.trim() : undefined;
    const busyTurn = existingTurn && existingTurn.turnId !== ownTurnId;
    const busyGuard = Boolean(record?.currentGuard) && existingTurn?.turnId !== ownTurnId;
    if (!input.allowBusy && (busyTurn || busyGuard)) {
      return this.finish({
        ok: false, sessionId: input.sessionId, kind: "prompt", commandId, runId: existingTurn?.turnId ?? defaultRunId,
        error: { code: "BUSY", message: "上一条消息仍在处理中，请稍后", retryable: true },
      });
    }
    // 显式指定 provider_id/model_name 时先应用模型（sidecar rpcPrompt 本身只消费 images/thinking_level）。
    if (input.options?.provider_id || input.options?.model_name) {
      if (!record) {
        return this.finish({ ok: false, sessionId: input.sessionId, kind: "prompt", commandId, runId: defaultRunId, error: { code: "SESSION_NOT_FOUND", message: "会话未加载到运行时", retryable: true } });
      }
      const modelFn = this.deps.applyPromptModel ?? (isWorkerSessionProxy(record) ? applyWorkerProxyPromptModel : applyPromptModelSelection);
      const modelResult = await modelFn(record, input.options, input.options.thinking_level);
      if (!modelResult.ok) {
        return this.finish({ ok: false, sessionId: input.sessionId, kind: "prompt", commandId, runId: defaultRunId, error: modelResult.error });
      }
    }
    // 非 WS 入口（REST / Transport）直接 prompt 时也登记回合状态，保证后续 steer/cancel/session_state 一致可见。
    const turnId = newTurnId(ownTurnId ?? defaultRunId);
    let createdTurn = false;
    if (!existingTurn) {
      createdTurn = true;
      setTurnState(input.sessionId, {
        turnId, userMessage: message, clientMsgId: input.clientMsgId ?? "",
        modelName: input.options?.model_name ?? "", providerId: input.options?.provider_id ?? "",
        maxTokens: 256_000, startedAt: performance.now(), priceStatus: "unknown", cacheStatus: "unknown",
        modelUsageRequests: [], requestCount: 0, finalAnswer: "", memoryActivity: [], cancelled: false,
        approvalCount: 0, approvalSignatures: new Map(),
      });
    }
    const options = input.options ?? {};
    const params: Record<string, unknown> = { session_id: input.sessionId, message };
    if (Array.isArray(options.images) && options.images.length) params.images = options.images;
    if (options.thinking_level) params.thinking_level = options.thinking_level;
    if (options.provider_id) params.provider_id = options.provider_id;
    if (options.model_name) params.model_name = options.model_name;
    const rpc = await this.deps.callRpc("prompt", params);
    const runId = existingTurn?.turnId ?? turnId;
    if (!rpc.ok) {
      if (createdTurn && getTurnState(input.sessionId)?.turnId === turnId) deleteTurnState(input.sessionId);
      return this.finish({ ok: false, sessionId: input.sessionId, kind: "prompt", commandId, runId, error: { code: "PROMPT_FAILED", message: rpc.error, retryable: true } });
    }
    return this.finish({ ok: true, sessionId: input.sessionId, kind: "prompt", commandId, runId, result: rpc.result });
  }

  private async executeSteer(input: RuntimeCommandInput, commandId: string): Promise<RuntimeCommandReceipt> {
    const mode = input.mode === "follow_up" || input.kind === "follow_up" ? "follow_up" : "steer";
    const message = typeof input.message === "string" ? input.message.trim().slice(0, 4000) : "";
    if (!message) {
      return this.finish({ ok: false, sessionId: input.sessionId, kind: "steer", commandId, runId: commandId, error: { code: "INVALID_INPUT", message: "steer message 不能为空", retryable: false } });
    }
    const state = getTurnState(input.sessionId);
    const record = this.deps.sessions.get(input.sessionId);
    // 进程模式下 record 为代理句柄（currentGuard/isStreaming 由 Worker 镜像刷新），后端本地 turnState 可能未登记。
    const running = Boolean(record && (record.currentGuard || record.session?.isStreaming));
    if (!running) {
      return this.finish({ ok: false, sessionId: input.sessionId, kind: "steer", commandId, runId: state?.turnId ?? commandId, error: { code: "NOT_RUNNING", message: "当前没有正在运行的回合可转向", retryable: true } });
    }
    try {
      const rpc = await this.deps.callRpc(mode, { session_id: input.sessionId, message });
      if (!rpc.ok) {
        this.deps.broadcast(input.sessionId, { type: "collaboration_update", payload: { status: "error", mode, message: rpc.error } });
        return this.finish({ ok: false, sessionId: input.sessionId, kind: "steer", commandId, runId: state?.turnId ?? commandId, error: { code: "STEER_FAILED", message: rpc.error, retryable: true } });
      }
      this.deps.broadcast(input.sessionId, { type: "collaboration_update", payload: { status: "queued", mode, message } });
      return this.finish({ ok: true, sessionId: input.sessionId, kind: "steer", commandId, runId: state?.turnId ?? commandId, result: rpc.result });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.deps.broadcast(input.sessionId, { type: "collaboration_update", payload: { status: "error", mode, message: text } });
      return this.finish({ ok: false, sessionId: input.sessionId, kind: "steer", commandId, runId: state?.turnId ?? commandId, error: { code: "STEER_FAILED", message: text, retryable: true } });
    }
  }

  private async executeCancel(input: RuntimeCommandInput, commandId: string): Promise<RuntimeCommandReceipt> {
    const sid = input.sessionId;
    const pendingBrief = getTaskBriefState(sid);
    if (pendingBrief) {
      deleteTaskBriefState(sid);
      const doneEvent = { type: "done", payload: { turn_id: pendingBrief.turnId, cancelled: true } };
      if (this.deps.emitKernelEvent) void this.deps.emitKernelEvent(sid, doneEvent);
      else this.deps.broadcast(sid, doneEvent);
      return this.finish({ ok: true, cancelled: true, sessionId: sid, kind: "cancel", commandId, runId: pendingBrief.turnId });
    }
    const state = getTurnState(sid);
    const record = this.deps.sessions.get(sid);
    if (record && (record.currentGuard || (isWorkerSessionProxy(record) && record.session?.isStreaming))) {
      if (state) state.cancelled = true;
      // AG-IDEMPOTENCY-001：只补发本轮自己的 finalAnswer，在 done{cancelled} 之前送达。
      if (state?.finalAnswer) {
        this.deps.broadcast(sid, { type: "answer", payload: { turn_id: state.turnId, content: state.finalAnswer, partial: true } });
        if (state.clientMsgId) {
          const ids = this.seenIds.get(sid) ?? [];
          if (!ids.includes(state.clientMsgId)) {
            ids.push(state.clientMsgId);
            this.seenIds.set(sid, ids);
          }
        }
      }
      const rpc = await this.callRpcCancel(sid);
      return this.finish({ ...rpc, sessionId: sid, kind: "cancel", commandId, runId: state?.turnId ?? commandId, cancelled: true });
    }
    if (record) {
      const rpc = await this.callRpcCancel(sid);
      return this.finish({ ...rpc, sessionId: sid, kind: "cancel", commandId, runId: commandId, cancelled: rpc.ok });
    }
    return this.finish({ ok: true, cancelled: false, sessionId: sid, kind: "cancel", commandId, runId: commandId });
  }

  private async callRpcCancel(sid: string): Promise<{ ok: boolean; error?: RuntimeError }> {
    try {
      const rpc = await this.deps.callRpc("cancel", { session_id: sid });
      return rpc.ok ? { ok: true } : { ok: false, error: { code: "CANCEL_FAILED", message: rpc.error, retryable: true } };
    } catch (error) {
      return { ok: false, error: { code: "CANCEL_FAILED", message: error instanceof Error ? error.message : String(error), retryable: true } };
    }
  }

  private async executeSessionState(input: RuntimeCommandInput, commandId: string, defaultRunId: string): Promise<RuntimeCommandReceipt> {
    const sid = input.sessionId;
    const rpc = await this.deps.callRpc("get_session_state", { session_id: sid });
    if (!rpc.ok) {
      return this.finish({ ok: false, sessionId: sid, kind: "session_state", commandId, runId: defaultRunId, error: { code: "SESSION_NOT_FOUND", message: rpc.error, retryable: false } });
    }
    const engineState = recordOf(rpc.result);
    const snapshot = this.deps.runtimeRegistry && runtimeV2Mode() !== "off" ? this.deps.runtimeRegistry.getSnapshot(sid) : undefined;
    const presence = workbenchPresenceStore.get(sid);
    const state: Record<string, unknown> = {
      ...engineState,
      ...(snapshot ? { runtime: snapshot, runtimeStatus: snapshot.status } : {}),
      ...(presence ? { presence } : {}),
    };
    return this.finish({
      ok: true, sessionId: sid, kind: "session_state", commandId, runId: defaultRunId,
      state, result: state, ...(snapshot ? { revision: snapshot.revision } : {}),
    });
  }

  private async executeSurface(input: RuntimeCommandInput, surface: "deck" | "canvas", commandId: string, defaultRunId: string): Promise<RuntimeCommandReceipt> {
    const sid = input.sessionId;
    const kind = surface === "deck" ? "deck_command" : "canvas_command";
    const action = typeof input.action === "string" ? input.action.trim() : "";
    const allowed = surface === "deck" ? DECK_ACTIONS : CANVAS_ACTIONS;
    if (!allowed.has(action)) {
      return this.finish({ ok: false, sessionId: sid, kind, commandId, runId: defaultRunId, error: { code: "INVALID_ACTION", message: `不支持${surface === "deck" ? "演示" : "画布"}命令动作：${action || "(空)"}`, retryable: false } });
    }
    const enabled = this.deps.isSurfaceEnabled ? this.deps.isSurfaceEnabled(surface) : isPluginActiveById(pluginIdForDocumentKind(surface));
    if (!enabled) {
      return this.finish({ ok: false, sessionId: sid, kind, commandId, runId: defaultRunId, error: { code: "PLUGIN_DISABLED", message: `${surface === "deck" ? "演示" : "画布"}插件已停用，命令未执行`, retryable: false } });
    }
    const args = recordOf(input.args);
    const context = {
      sessionId: sid,
      cwd: this.deps.sessions.get(sid)?.cwd,
      sendEvent: (eventSid: string, event: { type: string; payload: Record<string, unknown> }) => {
        if (this.deps.sendEvent) this.deps.sendEvent(eventSid, event);
        else this.deps.broadcast(eventSid, event);
      },
    };
    try {
      const timeoutMs = typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs)
        ? Math.min(Math.max(Math.floor(input.timeoutMs), 500), 120_000)
        : undefined;
      let result: unknown;
      if (isProcessWorkerMode()) {
        // 进程模式：面板命令也在会话 Worker 内执行，面板回执统一回到该 Worker 的 broker。
        const rpc = await this.deps.callRpc("worker_surface_command", {
          session_id: sid, surface, action, args, ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        });
        if (!rpc.ok) throw new Error(rpc.error);
        result = rpc.result;
      } else {
        result = surface === "deck"
          ? await runDeckCommand(context, action as DeckCommandAction, args, timeoutMs)
          : await runCanvasCommand(context, action as "read" | "apply" | "export", args, timeoutMs);
      }
      const resultRecord = recordOf(result);
      const receiptDoc = documentReceipt(sid, surface, result, commandId) as {
        runId?: string;
        materialIds?: string[];
        artifactManifest?: { sourceRefs?: Array<Record<string, unknown>> };
      };
      const revision = surfaceDocRevision(sid, surface, resultRecord);
      const materialIds = uniqueStrings([
        ...(receiptDoc.materialIds ?? []),
        ...uniqueStrings(resultRecord.materialIds ?? resultRecord.researchMaterialIds),
      ]);
      const sourceRefs = receiptDoc.artifactManifest?.sourceRefs
        ?? (Array.isArray(resultRecord.sourceRefs) ? resultRecord.sourceRefs as Array<Record<string, unknown>> : []);
      return this.finish({
        ok: true, sessionId: sid, kind, commandId,
        runId: receiptDoc.runId ?? defaultRunId,
        changed: action !== "read",
        ...(revision !== undefined ? { revision } : {}),
        result, materialIds, sourceRefs,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.finish({
        ok: false, sessionId: sid, kind, commandId, runId: defaultRunId,
        error: { code: "SURFACE_COMMAND_FAILED", message, retryable: /超时|timeout|稍后/i.test(message) },
      });
    }
  }
}

const hubEntries = new WeakMap<ChatWsHub, RuntimeCommandEntry>();

/** WS 处理器共享的入口实例（每个 ChatWsHub 一个，复用 seenClientMsgIds 与 runtimeRegistry）。 */
export function getRuntimeEntryForHub(hub: ChatWsHub): RuntimeCommandEntry {
  let entry = hubEntries.get(hub);
  if (!entry) {
    entry = new RuntimeCommandEntry({
      sessions: hub.sessions,
      seenClientMsgIds: hub.seenClientMsgIds,
      callRpc: (method, params) => hub.callRpc(method, params),
      broadcast: (sessionId, event) => hub.broadcast(sessionId, event),
      emitKernelEvent: (sessionId, event) => onKernelEvent(hub, sessionId, event),
      runtimeRegistry: hub.runtimeRegistry,
    });
    hubEntries.set(hub, entry);
  }
  return entry;
}
