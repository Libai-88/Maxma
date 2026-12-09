/**
 * Cowork 运行器的常量与共享类型。
 *
 * 从 cowork-orchestrator.ts 抽出来：事件处理要从同一张工具清单与审批 TTL 取值，
 * 而 orchestrator 已到 787 行（上限 800）。类型放这里，事件模块与主体都能引用，
 * 不会为了一个常量把整个类拖进来。
 */

/** Cowork 会话可用的工具：写工具在计划批准前由 applyToolPhase 临时摘掉。 */
export const COWORK_TOOLS = [
  "read",
  "edit",
  "write",
  "grep",
  "find",
  "ls",
  "read_office_file",
  "write_office_file",
  "edit_office_file",
  "cowork_update_steps",
  "submit_plan",
] as const;

/** 计划批准前只暴露只读工具与提交入口；写工具在批准后才激活。 */
export const COWORK_PLAN_TOOLS = [
  "read",
  "grep",
  "find",
  "ls",
  "read_office_file",
  "cowork_update_steps",
  "submit_plan",
] as const;

export const PLAN_APPROVAL_TTL_MS = 10 * 60 * 1000;
export const TOOL_APPROVAL_TTL_MS = 5 * 60 * 1000;

export interface ActiveSession {
  taskId: string;
  runId: string;
}

export interface RpcReply {
  ok: boolean;
  result?: unknown;
  error?: string;
}
