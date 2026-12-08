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
import type { PiDoneGuard } from "../events";
import { rejectPendingPiPlansForSession } from "../plan";
import { MAX_TOOL_CALLS_PER_TURN } from "./shared";
import type { RpcContext } from "./shared";

// ---- prompt ----
export async function rpcPrompt(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId } = ctx;
    const message: string = params?.message as string;
    if (!message) {
      io.sendError(id, "Missing required parameter: message");
      return;
    }
    // 队列串行（与 OMP 版同语义：并发 prompt 排队，事件经订阅层转发）
    record.promptQueue = record.promptQueue.then(async () => {
      const guard: PiDoneGuard = { done: false };
      record.currentGuard = guard;
      record.toolCallCount = 0;
      try {
        await orchestratePiPrompt(record.session, message, guard, (event) =>
          io.sendEvent(sessionId, event),
        );
      } finally {
        if (record.currentGuard === guard) record.currentGuard = null;
      }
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
    const disposition = method === "steer"
      ? await record.session.steer(message)
      : await record.session.followUp(message);
    io.send(id, { ok: true, disposition });
    return;
  }

// ---- cancel ----
export async function rpcCancel(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId } = ctx;
    handlePiCancelGuard(record.currentGuard, (event) => io.sendEvent(sessionId, event));
    // 官方 abort()：停止活动操作并等待 idle；同时拒绝全部在途审批防挂起
    record.approvalGate.rejectAll("cancelled");
    // 扩展对话框同理：不清会让扩展 handler 的 promise 永远悬着。
    record.extensionUi.rejectAll();
    await record.session.abort().catch(() => {});
    io.send(id, { ok: true });
    return;
  }

// ---- destroy_session ----
export async function rpcDestroySession(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, deps, sessionId } = ctx;
    record.unsubscribe();
    record.approvalGate.rejectAll("session destroyed");
    record.extensionUi.rejectAll();
    rejectPendingPiPlansForSession(deps.pendingPlans, sessionId);
    try {
      record.session.dispose();
    } catch {
      // best-effort
    }
    deps.sessions.delete(sessionId);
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
