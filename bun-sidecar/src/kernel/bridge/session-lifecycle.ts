/**
 * kernel/bridge/session-lifecycle.ts — 会话生命周期类 RPC。
 *
 * 从 `kernel/bridge-pi.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家：
 * 每个 `if (method === "x") { ... }` 的方法体原样复制进 `rpcX(ctx)`，
 * 分发器里对应位置改写成一行调用。
 *
 * 为什么这六个在一起：都是「一轮对话的开始与终结」——起轮(prompt/steer)、
 * 中止(cancel)、销毁、以及两个只读快照(get_health/get_session_state)。
 * 它们共享 promptQueue / currentGuard 这一对回合状态，拆开会让
 * 「谁在跑、能不能取消」的判据分散到两个文件。 */

import { orchestratePiPrompt, handlePiCancelGuard } from "../prompt";
import { loadPromptImages } from "../prompt-images";
import { expandAtFiles } from "../at-files";
import type { PiDoneGuard } from "../events";
import { createTurnMetrics } from "../turn-metrics";
import { rejectPendingPiPlansForSession } from "../plan";
import { rejectPendingAskUser } from "../../tools/ask-user";
import { MAX_TOOL_CALLS_PER_TURN } from "./shared";
import type { RpcContext } from "./shared";
import { createLocalPowerShellOperations, type BashOperations } from "@earendil-works/pi-coding-agent";
import { ensureBashOnPath } from "../shell-availability";
import { clearMaterialResearch } from "../../tools/material-research-ledger";
import { cancelSessionMaterialJobs } from "../../tools/session-material-jobs";
import { deckCommandBroker } from "../../tools/deck-broker";
import { canvasCommandBroker } from "../../tools/canvas-broker";
import { cancelSessionActiveRuns } from "../../store/run-store";

function cancelSessionWork(sessionId: string): void {
  try { cancelSessionMaterialJobs(sessionId); } catch { /* best-effort */ }
  try { deckCommandBroker.cancelSession(sessionId); } catch { /* best-effort */ }
  try { canvasCommandBroker.cancelSession(sessionId); } catch { /* best-effort */ }
}

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type ThinkingLevel = (typeof THINKING_LEVELS)[number];

function normalizeThinkingLevel(value: unknown): ThinkingLevel | null {
  return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value)
    ? (value as ThinkingLevel)
    : null;
}

// ---- set_thinking_level ----
export async function rpcSetThinkingLevel(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
  const level = normalizeThinkingLevel(params?.level ?? params?.thinking_level);
  if (!level) {
    io.sendError(id, `不支持的思考档位：${String(params?.level ?? params?.thinking_level ?? "")}`);
    return;
  }
  try {
    record.session.setThinkingLevel(level);
    io.send(id, { ok: true, level: record.session.thinkingLevel });
  } catch (error) {
    io.sendError(id, `设置思考档位失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---- cycle_thinking_level ----
export async function rpcCycleThinkingLevel(ctx: RpcContext): Promise<void> {
  const { io, record, id } = ctx;
  try {
    // pi 按当前模型能力裁剪档位；模型不支持思考时返回 undefined，这里如实
    // 回 supported:false，不伪造一个“已切换”的档位。
    const supported = record.session.supportsThinking();
    const level = supported
      ? record.session.cycleThinkingLevel({ persist: false })
      : undefined;
    io.send(id, {
      ok: true,
      supported,
      level: level ?? record.session.thinkingLevel,
      available: record.session.getAvailableThinkingLevels(),
    });
  } catch (error) {
    io.sendError(id, `切换思考档位失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---- abort_retry ----
export async function rpcAbortRetry(ctx: RpcContext): Promise<void> {
  const { io, record, id } = ctx;
  try {
    // pi 的自动重试可能卡在退避等待；abortRetry 是官方取消入口。没有在重试
    // 时也返回 aborted:false + 当前状态，调用方可安全重放。
    const aborted = record.session.isRetrying;
    record.session.abortRetry();
    io.send(id, {
      ok: true,
      aborted,
      is_retrying: record.session.isRetrying,
    });
  } catch (error) {
    io.sendError(id, `取消自动重试失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---- bash（用户 shell 模式）----
export async function rpcBash(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId } = ctx;
  const command = typeof params?.command === "string" ? params.command.trim() : "";
  if (!command) {
    io.sendError(id, "Missing required parameter: command");
    return;
  }
  if (record.session.isBashRunning) {
    io.sendError(id, "已有 shell 命令在执行，请等待完成或先取消");
    return;
  }
  const excludeFromContext = params?.exclude_from_context === true;
  const executionId = typeof params?.execution_id === "string" && params.execution_id
    ? params.execution_id
    : `shell-${Date.now()}`;
  // pi 的 executeBash 默认走 bash；Windows 没有 bash 时用官方 PowerShell
  // operations 顶替，和会话里的 powershell 工具体验一致。输出仍由 pi 记录成
  // BashExecutionMessage，`exclude_from_context` 对应 pi CLI 的 `!!`。
  const operations = process.platform === "win32" && !ensureBashOnPath().bashPath
    ? createLocalPowerShellOperations() as unknown as BashOperations
    : undefined;
  try {
    const result = await record.session.executeBash(command, (chunk) => {
      io.sendEvent(sessionId, {
        type: "bash_execution_update",
        payload: { id: executionId, delta: chunk },
      });
    }, {
      excludeFromContext,
      id: executionId,
      ...(operations ? { operations } : {}),
    });
    io.send(id, {
      ok: true,
      execution_id: executionId,
      output: result.output,
      exit_code: result.exitCode ?? null,
      cancelled: result.cancelled,
      truncated: result.truncated,
      ...(result.fullOutputPath ? { full_output_path: result.fullOutputPath } : {}),
      ...(result.fullOutputError ? { full_output_error: result.fullOutputError } : {}),
      exclude_from_context: excludeFromContext,
    });
  } catch (error) {
    io.sendError(id, `shell 执行失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---- abort_bash ----
/**
 * 取消正在执行的用户 shell。pi CLI 里长命令按 Esc 能停；Maxma 的 `!` 走 REST，
 * 没有这条 RPC 时 HTTP 请求会一直挂到命令自己结束，停止按钮对 shell 无效。
 * 语义与 pi `AgentSession.abortBash()` 对齐：不抛错，返回当时是否真的在跑。
 */
export async function rpcAbortBash(ctx: RpcContext): Promise<void> {
  const { io, record, id } = ctx;
  try {
    const aborted = record.session.isBashRunning;
    if (aborted) {
      record.session.abortBash();
      // abortBash() 只发终止信号，子进程真正退出是异步的。立刻读
      // isBashRunning 往往还是 true，调用方会误判“没停掉”。给进程
      // 一个很短的收尾窗口，返回真实状态；不阻塞正常路径（本来就没跑）。
      await Bun.sleep(200);
    }
    io.send(id, { ok: true, aborted, running: record.session.isBashRunning });
  } catch (error) {
    io.sendError(id, `取消 shell 失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---- prompt ----
export async function rpcPrompt(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId } = ctx;
    const message = typeof params?.message === "string" ? params.message : "";
    if (!message) {
      io.sendError(id, "Missing required parameter: message");
      return;
    }
    // 图片在入队前一次性读盘并校验。失败直接回 RPC 错误，不把“缺图”的
    // prompt 悄悄发出去——模型以为用户没附图，用户以为发了，是最坏的组合。
    const loaded = loadPromptImages(
      Array.isArray(params?.images) ? params.images : [],
      record.cwd,
    );
    if (loaded.errors.length > 0) {
      io.sendError(id, `图片附件不可用：${loaded.errors.join("；")}`);
      return;
    }
    // pi RPC mode 不支持 CLI 的 @file 参数，这里补一层受限展开；错误只写
    // `<file error>` 标记，不阻断整轮。
    const expanded = expandAtFiles(message, record.cwd ?? process.cwd(), { maxImages: Math.max(0, 8 - loaded.images.length) });
    const promptMessage = expanded.text;
    const promptImages = [...loaded.images, ...expanded.images];
    // 思考档位是 pi 的 session 级状态；在排队回调真正开跑前设置，
    // 保证每个 prompt 用自己的档位且不会提前覆盖前一个排队任务。
    const requestedLevel = params?.thinking_level;
    let level: ThinkingLevel | null = null;
    if (requestedLevel !== undefined) {
      level = normalizeThinkingLevel(requestedLevel);
      if (!level) {
        io.sendError(id, `不支持的思考档位：${String(requestedLevel)}`);
        return;
      }
    }
    const generation = record.promptGeneration;
    // 队列串行（与 OMP 版同语义：并发 prompt 排队，事件经订阅层转发）
    record.promptQueue = record.promptQueue
      .catch(() => {})
      .then(async () => {
        if (generation !== record.promptGeneration) return;
        const guard: PiDoneGuard = { done: false };
        record.currentGuard = guard;
        record.toolCallCount = 0;
        record.turnMetrics = createTurnMetrics();
        try {
          if (level) record.session.setThinkingLevel(level);
          await orchestratePiPrompt(
            record.session,
            promptMessage,
            guard,
            (event) => io.sendEvent(sessionId, event),
            promptImages.length > 0 ? { images: promptImages } : {},
          );
        } finally {
          if (record.currentGuard === guard) record.currentGuard = null;
        }
      })
      .catch((error) => {
        console.warn("[kernel] prompt 队列任务异常:", error instanceof Error ? error.message : String(error));
      });
    io.send(id, { ok: true });
    return;
  }

// ---- steer ----
export async function rpcSteer(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, method } = ctx;
    const message = typeof params?.message === "string" ? params.message.trim().slice(0, 4000) : "";
    if (!message) {
      io.sendError(id, "Missing required parameter: message");
      return;
    }
    const loaded = loadPromptImages(
      Array.isArray(params?.images) ? params.images : [],
      record.cwd,
    );
    if (loaded.errors.length > 0) {
      io.sendError(id, `图片附件不可用：${loaded.errors.join("；")}`);
      return;
    }
    const expanded = expandAtFiles(message, record.cwd ?? process.cwd(), { maxImages: Math.max(0, 8 - loaded.images.length) });
    const images = [...loaded.images, ...expanded.images];
    const disposition = method === "steer"
      ? await record.session.steer(expanded.text, images.length > 0 ? images : undefined)
      : await record.session.followUp(expanded.text, images.length > 0 ? images : undefined);
    io.send(id, { ok: true, disposition });
    return;
  }

// ---- clear_queue ----
  // pi 的 steer/followUp 队列会跨轮保留；用户改主意时需要能清空。
  // `session.clearQueue()` 返回被清掉的 steering/followUp 文本，原样回执。
export async function rpcClearQueue(ctx: RpcContext): Promise<void> {
  const { io, record, id } = ctx;
  try {
    const cleared = record.session.clearQueue();
    io.send(id, {
      ok: true,
      steering: cleared.steering,
      follow_up: cleared.followUp,
      cleared: cleared.steering.length + cleared.followUp.length,
    });
  } catch (error) {
    io.sendError(id, `清空队列失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---- cancel ----
export async function rpcCancel(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId } = ctx;
    record.promptGeneration += 1;
    try {
      record.session.clearQueue();
    } catch {
      // best-effort
    }
    handlePiCancelGuard(record.currentGuard, (event) => io.sendEvent(sessionId, event));
    // 官方 abort()：停止活动操作并等待 idle；同时拒绝全部在途审批防挂起
    record.approvalGate.rejectAll("cancelled");
    // 扩展对话框同理：不清会让扩展 handler 的 promise 永远悬着。
    record.extensionUi.rejectAll();
    rejectPendingAskUser(sessionId, "cancelled");
    cancelSessionWork(sessionId);
    try { cancelSessionActiveRuns(sessionId); } catch { /* best-effort */ }
    await record.session.abort().catch(() => {});
    io.send(id, { ok: true });
    return;
  }

// ---- destroy_session ----
export async function rpcDestroySession(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, deps, sessionId } = ctx;
    record.unsubscribe();
    record.unsubscribe = () => {};
    record.promptGeneration += 1;
    try {
      record.session.clearQueue();
    } catch {
      // best-effort
    }
    handlePiCancelGuard(record.currentGuard, (event) => io.sendEvent(sessionId, event));
    record.currentGuard = null;
    record.approvalGate.rejectAll("session destroyed");
    record.extensionUi.rejectAll();
    rejectPendingAskUser(sessionId, "session destroyed");
    rejectPendingPiPlansForSession(deps.pendingPlans, sessionId);
    cancelSessionWork(sessionId);
    try {
      await record.session.abort();
    } catch {
      // best-effort
    }
    try {
      record.session.dispose();
    } catch {
      // best-effort
    }
    deps.sessions.delete(sessionId);
    clearMaterialResearch(sessionId);
    io.send(id, { ok: true });
    return;
  }

// ---- get_health ----
export async function rpcGetHealth(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    io.send(id, {
      ok: true,
      engine: "pi",
      streaming: record.session.isStreaming,
      pending_approvals: record.approvalGate.pendingCount(),
    });
    return;
  }

// ---- get_session_state ----
  // ── 会话状态（STATE-001）──
  //
  // pi 的 `AgentSession` 暴露了一组"当前是什么状态"的只读视图：选中模型、
  // **虚拟模型路由后的实际模型**（`routedModel`）、思考档位、是否空闲、是否在压缩。
  // 此前 Maxma 一个都没读——界面上「模型」显示的是它自己记的那个 id，
  // 引擎实际用谁回的话完全不可见。
  //
  // `routedModel` 尤其重要：选中虚拟模型时（扩展通过 `pi.registerVirtualModel`
  // 注册），`model` 是虚拟选择，`routedModel` 才是**最近一次真正应答的物理模型**。
  // 不暴露它，用户就永远不知道自动路由把他发给了谁。
export async function rpcGetSessionState(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const session = record.session;
    const current = session.model;
    const routed = session.routedModel;
    io.send(id, {
      model: current ? { provider: current.provider, id: current.id, name: current.name } : null,
      // 只有虚拟模型被选中、且已有成功应答时才非空。
      routed_model: routed?.model
        ? { provider: routed.model.provider, id: routed.model.id, name: routed.model.name, thinking_level: routed.thinkingLevel ?? null }
        : null,
      thinking_level: session.thinkingLevel,
      is_streaming: session.isStreaming,
      is_idle: session.isIdle,
      session_name: session.sessionManager.getSessionName() ?? null,
    });
    return;
  }
