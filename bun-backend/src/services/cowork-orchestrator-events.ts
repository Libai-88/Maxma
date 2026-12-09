/**
 * cowork-orchestrator-events.ts — kernel 事件 → 任务表 / 步骤 / 产物。
 *
 * 从 orchestrator 拆出：这里是「事件进来之后怎么落库」的一张分发表，
 * 与「任务怎么启动/暂停/恢复」是两条独立的变更线。主体只保留生命周期方法，
 * 并把自身能力以 deps 形式传进来，避免两个文件互相 import 成环。
 */
import { recordToolCompletion } from "./cowork-tool-artifacts";
import { finishCoworkRun } from "./cowork-run-finish";
import { asRecord, str, truncate } from "./cowork-utils";
import {
  PLAN_APPROVAL_TTL_MS,
  TOOL_APPROVAL_TTL_MS,
  type ActiveSession,
} from "./cowork-orchestrator-types";
import type { CoworkStore } from "./cowork-store";

/** 事件处理需要的主体能力：存储、会话映射与收尾动作。 */
export interface CoworkEventHandlerDeps {
  store: CoworkStore;
  active: Map<string, ActiveSession>;
  /** tool_start 记下的输入，tool_end 时取出附到产物上。 */
  toolInputs: Map<string, string>;
  expirePendingApprovals: (taskId: string, reason: string) => void;
  failRun: (taskId: string, runId: string, message: string) => void;
}

/** .onDone 需要从主体借 expirePendingApprovals 与 active，避免重复实现。 */
interface DoneDeps extends CoworkEventHandlerDeps {}
  // ── kernel 事件 → 任务表/步骤/产物 ──
export function handleCoworkEvent(
  deps: CoworkEventHandlerDeps,
  sessionId: string,
  event: { type: string; payload: Record<string, unknown> },
): void {
    const active = deps.active.get(sessionId);
    if (!active) return;
    const { taskId, runId } = active;
    const payload = asRecord(event.payload);

    if (event.type === "plan_proposed") {
      onPlanProposed(deps, taskId, runId, payload);
      return;
    }
    if (event.type === "plan_completed") {
      deps.store.appendEvent(taskId, runId, "cowork.plan.completed", {
        summary: payload.summary ?? {},
      });
      return;
    }
    if (event.type === "ask_user") {
      onAskUser(deps, taskId, runId, payload);
      return;
    }
    if (event.type === "cowork.steps.updated") {
      onStepsUpdated(deps, taskId, runId, payload);
      return;
    }
    if (event.type === "tool_start") {
      const toolCallId = str(payload.tool_call_id);
      if (toolCallId) deps.toolInputs.set(toolCallId, str(payload.input));
      deps.store.appendEvent(taskId, runId, "cowork.tool.started", {
        tool_name: str(payload.tool_name),
        tool_call_id: toolCallId,
      });
      return;
    }
    if (event.type === "tool_end") {
      const toolCallId = str(payload.tool_call_id);
      const input = deps.toolInputs.get(toolCallId) ?? "";
      deps.toolInputs.delete(toolCallId);
      onToolEnd(deps, taskId, runId, payload, input);
      return;
    }
    if (event.type === "tool_error") {
      deps.store.appendEvent(taskId, runId, "cowork.tool.failed", {
        tool_name: str(payload.tool_name),
        tool_call_id: str(payload.tool_call_id),
        error: truncate(str(payload.error), 1000),
      });
      return;
    }
    if (event.type === "answer") {
      const content = str(payload.content);
      if (content.trim()) {
        deps.store.appendEvent(taskId, runId, "cowork.answer", {
          content: truncate(content, 4000),
        });
      }
      return;
    }
    if (event.type === "error") {
      deps.store.appendEvent(taskId, runId, "cowork.agent.error", {
        code: str(payload.code, "AGENT_ERROR"),
        message: truncate(str(payload.message), 2000),
      });
      deps.failRun(taskId, runId, str(payload.message, "Agent error"));
      return;
    }
    if (event.type === "done") {
      onDone(deps, taskId, runId);
    }
  }

  function onPlanProposed(
    deps: CoworkEventHandlerDeps,
    taskId: string,
    runId: string,
    payload: Record<string,
    unknown>,
  ): void {
    const planId = str(payload.plan_id);
    if (!planId) return;
    const existing = deps.store.getPendingApprovals(taskId).find((approval) => {
      if (approval.kind !== "plan") return false;
      try {
        return str((JSON.parse(approval.payload_json) as Record<string, unknown>).plan_id) === planId;
      } catch {
        return false;
      }
    });
    const steps = Array.isArray(payload.steps) ? payload.steps.map((step) => String(step)) : [];
    const planText = str(payload.plan_text);
    // 计划的步骤先落为 pending，后面的 cowork_update_steps 只更新真实状态。
    for (let i = 0; i < steps.length; i += 1) {
      deps.store.upsertStep({
        runId,
        seq: i + 1,
        label: truncate(steps[i]!.trim() || `步骤 ${i + 1}`, 200),
        status: "pending",
        detail: { source: "plan", index: i + 1 },
      });
    }
    const task = deps.store.getTask(taskId);
    if (task.status === "planning" || task.status === "running") {
      deps.store.transitionTask(taskId, "awaiting_plan");
    }
    if (!existing) {
      deps.store.createApproval({
        taskId,
        runId,
        kind: "plan",
        payload: { plan_id: planId, plan_text: planText, steps },
        ttlMs: PLAN_APPROVAL_TTL_MS,
      });
    } else {
      deps.store.appendEvent(taskId, runId, "cowork.plan.proposed", {
        approval_id: existing.id,
        plan_id: planId,
        steps,
        message: "计划仍在等待批准",
      });
    }
  }

  function onAskUser(
    deps: CoworkEventHandlerDeps,
    taskId: string,
    runId: string,
    payload: Record<string,
    unknown>,
  ): void {
    const interactionId = str(payload.interaction_id);
    if (!interactionId) return;
    const task = deps.store.getTask(taskId);
    if (task.status === "running") deps.store.transitionTask(taskId, "awaiting_approval");
    const existing = deps.store.getPendingApprovals(taskId).find((approval) => {
      if (approval.kind !== "tool") return false;
      try {
        return str((JSON.parse(approval.payload_json) as Record<string, unknown>).interaction_id) === interactionId;
      } catch {
        return false;
      }
    });
    if (existing) return;
    deps.store.createApproval({
      taskId,
      runId,
      kind: "tool",
      payload: {
        interaction_id: interactionId,
        tool_name: str(payload.tool_name),
        tool_call_id: str(payload.tool_call_id),
        question: str(payload.question),
        risk_level: str(payload.risk_level, "medium"),
        options: payload.options ?? [],
        tool_input: truncate(str(payload.tool_input, "{}"), 1500),
      },
      ttlMs: TOOL_APPROVAL_TTL_MS,
    });
  }

  function onStepsUpdated(
    deps: CoworkEventHandlerDeps,
    taskId: string,
    runId: string,
    payload: Record<string,
    unknown>,
  ): void {
    const steps = Array.isArray(payload.steps) ? payload.steps : [];
    for (const raw of steps) {
      const step = asRecord(raw);
      const seq = Number(step.seq);
      const label = str(step.label).trim();
      const status = str(step.status) as "pending" | "running" | "completed" | "failed" | "skipped";
      if (!Number.isInteger(seq) || seq < 1 || !label || !["pending", "running", "completed", "failed", "skipped"].includes(status)) {
        continue;
      }
      deps.store.upsertStep({
        runId,
        seq,
        label: truncate(label, 200),
        status,
        detail: { detail: truncate(str(step.detail), 1000), source: "agent" },
        startedAt: status === "running" ? new Date().toISOString() : undefined,
        endedAt: status === "completed" || status === "failed" || status === "skipped" ? new Date().toISOString() : undefined,
      });
    }
    deps.store.appendEvent(taskId, runId, "cowork.steps.updated", {
      count: steps.length,
    });
  }

  function onToolEnd(
    deps: CoworkEventHandlerDeps,
    taskId: string,
    runId: string,
    payload: Record<string,
    unknown>,
    input = "",
  ): void {
    recordToolCompletion(deps.store, taskId, runId, payload, input);
  }

  function onDone(deps: DoneDeps, taskId: string, runId: string): void {
    finishCoworkRun({
      store: deps.store,
      expirePendingApprovals: (id, reason) => deps.expirePendingApprovals(id, reason),
      deactivateSession: (sessionId) => deps.active.delete(sessionId),
    }, taskId, runId);
  }
