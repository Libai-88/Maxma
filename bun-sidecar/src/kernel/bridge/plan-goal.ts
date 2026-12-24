/**
 * kernel/bridge/plan-goal.ts — 计划模式与目标模式类 RPC。
 *
 * 从 `kernel/bridge-pi.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家：
 * 每个 `if (method === "x") { ... }` 的方法体原样复制进 `rpcX(ctx)`，
 * 分发器里对应位置改写成一行调用。
 *
 * 为什么这五个在一起：`planMode` 与 `goalState` 是 `PiSessionRecord` 上相邻的两个
 * 会话级模式字段，且 `checkpoint_action` 同时读两者（检查点能落在计划或目标上）。
 * 拆开会让「同一个检查点按钮」的判定分散到两个文件。 */

import { PI_PLAN_MODE_DIRECTIVE, createSubmitPlanTool, rejectPendingPiPlansForSession, resolvePiPlanAction } from "../plan";
import { applyGoalAction, goalReminder, goalUpdatedEvent, restoreGoalState } from "../goal";
import type { RpcContext } from "./shared";
import { switchBranchAndSyncMessages } from "./session-tree";

// ---- checkpoint_action ----
export async function rpcCheckpointAction(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId, deps } = ctx;
    // 官方机制落点：pi 会话树自带 label（书签）条目——save = 给当前叶子打标签
    // （appendLabelChange），restore = branch() 回到该条目重新展开分支。
    // 取代 OMP 版的"追加指令消息让 agent 调 checkpoint/rewind 工具"——
    // 无需额外 LLM 回合，且条目原样保留（append-only）。
    const action: string = params?.action as string;
    if (action !== "save" && action !== "restore") {
      io.sendError(id, `Unknown checkpoint action: ${action}`);
      return;
    }
    const sm = record.session.sessionManager;
    if (action === "save") {
      const leafId = sm.getLeafId();
      if (!leafId) {
        io.sendError(id, "No conversation entries to checkpoint");
        return;
      }
      const label = (params?.goal as string) || "user-requested checkpoint";
      sm.appendLabelChange(leafId, label);
      io.sendEvent(sessionId, {
        type: "notice",
        payload: { level: "info", message: `检查点已保存：${label}`, source: "checkpoint" },
      });
      io.send(id, { ok: true, action, entry_id: leafId, label });
      return;
    }
    // restore：找最近一个带 label 的条目（从当前分支末尾向前）
    const branch = sm.getBranch() as Array<{ id?: string; type?: string }>;
    let targetId: string | undefined;
    for (let i = branch.length - 1; i >= 0; i--) {
      const entry = branch[i]!;
      if (entry.type === "label") {
        // label 条目的 targetId 才是被标记的会话条目
        const targetIdRaw = (entry as unknown as { targetId?: string }).targetId;
        if (targetIdRaw) {
          targetId = targetIdRaw;
          break;
        }
      }
    }
    if (!targetId) {
      io.send(id, { ok: true, action, restored: false, detail: "没有可恢复的检查点" });
      return;
    }
    // 精确 branch 到 label 目标条目并同步 agent.state.messages（裸 sm.branch 不会更新 session.messages）
    switchBranchAndSyncMessages(record.session, targetId);
    io.sendEvent(sessionId, {
      type: "notice",
      payload: { level: "info", message: "已恢复到最近检查点", source: "checkpoint" },
    });
    io.send(id, { ok: true, action, restored: true, entry_id: targetId });
    return;
  }

// ---- set_plan_mode ----
export async function rpcSetPlanMode(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId } = ctx;
    // 自建计划模式（§6.2 任务 4）：enabled=true → 置位 + followUp 注入指令
    // （官方排队语义：空闲时随下一轮到达，流式中则按 followUpMode 处理）；
    // enabled=false → 退出计划态（在途审批由 submit_plan 的 planMode 检查兜底）。
    const enabled = params?.enabled === true;
    record.planMode = enabled;
    if (enabled) {
      const generation = record.promptGeneration;
      record.promptQueue = record.promptQueue
        .catch(() => {})
        .then(async () => {
          if (generation !== record.promptGeneration) return;
          await record.session.followUp(PI_PLAN_MODE_DIRECTIVE).catch(() => {});
        });
    }
    io.send(id, { ok: true, enabled });
    return;
  }

// ---- plan_action ----
export async function rpcPlanAction(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, deps } = ctx;
    const planId: string = params?.plan_id as string;
    const action: string = params?.action as string;
    if (!planId || !["approve", "reject", "modify"].includes(action)) {
      io.sendError(id, "Missing/invalid required parameters: plan_id, action");
      return;
    }
    const matched = resolvePiPlanAction(deps.pendingPlans, planId, {
      action: action as "approve" | "reject" | "modify",
      modifiedPlan: params?.modified_plan as string | undefined,
      reason: params?.reason as string | undefined,
    });
    io.send(id, { ok: true, matched });
    return;
  }

// ---- goal_action ----
export async function rpcGoalAction(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId } = ctx;
    // 目标模式（§6.2 任务 4 自建）：状态机 + goal_updated 事件（契约不变）+
    // 官方 custom entry 持久化（跨重启恢复）+ followUp 注入目标提醒。
    const action: string = params?.action as string;
    if (!["set", "replace", "pause", "resume", "drop"].includes(action)) {
      io.sendError(id, `Unknown goal action: ${action}`);
      return;
    }
    if ((action === "set" || action === "replace") && !String(params?.objective ?? "").trim()) {
      io.sendError(id, "Goal objective is required");
      return;
    }
    record.goalState = applyGoalAction(record.goalState, action, {
      objective: params?.objective as string | undefined,
      token_budget: params?.token_budget,
    });
    // 官方 custom entry 持久化（append-only 树内，不参与 LLM 上下文）
    try {
      record.session.sessionManager.appendCustomEntry("maxma:goal", record.goalState);
    } catch {
      // 持久化失败不阻断状态更新（内存态仍生效）
    }
    io.sendEvent(sessionId, goalUpdatedEvent(record.goalState));
    const reminder = goalReminder(record.goalState);
    if (reminder) {
      const generation = record.promptGeneration;
      record.promptQueue = record.promptQueue
        .catch(() => {})
        .then(async () => {
          if (generation !== record.promptGeneration) return;
          await record.session.followUp(reminder).catch(() => {});
        });
    }
    io.send(id, {
      ok: true,
      action,
      state: {
        enabled: record.goalState.enabled,
        mode: record.goalState.mode,
        goal: record.goalState.goal,
      },
    });
    return;
  }

// ---- get_goal_state ----
export async function rpcGetGoalState(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    io.send(id, { state: record.goalState.enabled ? record.goalState : null });
    return;
  }
