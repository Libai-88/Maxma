/**
 * 演示/画布共用的工作流闸门：研究前置、跳过阶段需用户确认、来源核对。
 *
 * 状态机在 `web/src/lib/runbook.ts`（纯函数，可被前端与脚本直接跑）；
 * 这里补的是**只有工具层能做的事**——弹确认卡、核对账本、把 approvedBy 置成 user。
 * 模型自己写进 runbook 的任何字段都不算数：只有经过这里才会得到 user 级跳过。
 */
import { requestUserAnswer } from "./ask-user";
import { verifyResearchSource } from "./web-ledger";

/** 跳过这些阶段必须用户点确认（brief 不在此列：它只是记录受众与目标）。 */
export const GUARDED_SKIP_STAGES = ["research", "plan", "review"] as const;

const STAGE_LABELS: Record<string, string> = {
  research: "研究",
  plan: "大纲确认",
  review: "视觉审阅",
};

export interface RunbookSnapshot {
  mode?: unknown;
  plan?: unknown;
  researchCount?: unknown;
  skipped?: unknown;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** 只取对象形态的 operation（数组里的脏项留到工具自己的校验去报错）。 */
export function operationRecords(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Record<string, unknown> => (
    Boolean(item) && typeof item === "object" && !Array.isArray(item)
  ));
}

/**
 * `add_research` 的每条结论都要指得出处。
 *
 * `source` 是模型写的字符串，编一个看起来像的链接也能过——所以拿本会话的来源账本核：
 * 账本里的 URL、工作区内真实存在的文件、"用户提供" 才接受。
 */
export function researchSourceFailure(
  context: { sessionId: string; cwd?: string },
  operations: readonly Record<string, unknown>[],
): string | null {
  const bad: string[] = [];
  for (const operation of operations) {
    if (operation.op !== "add_research") continue;
    const incoming = Array.isArray(operation.findings) ? operation.findings : [operation];
    for (const item of incoming) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const finding = typeof entry.finding === "string" ? entry.finding.trim() : "";
      if (!finding) continue;
      const source = typeof entry.source === "string" ? entry.source : "";
      const check = verifyResearchSource(context.sessionId, source, { cwd: context.cwd });
      if (check.verdict === "unverified") {
        bad.push(`「${finding.slice(0, 30)}」${check.reason ? `（${check.reason}）` : ""}`);
      }
    }
  }
  if (bad.length === 0) return null;
  return (
    `研究来源未通过核对：${bad.join("；")}。` +
    "先用 web_fetch 取该页（或用 web_search 找到它），把 source 写成本会话抓到过的 URL；" +
    "来源是工作区文件就写文件路径；结论来自用户就直接写“用户提供”。"
  );
}

/** read 回执里「用户确认过」的跳过阶段；模型自证的跳过不算。 */
export function userApprovedSkips(runbook: RunbookSnapshot | undefined): Set<string> {
  const out = new Set<string>();
  const skipped = runbook?.skipped;
  if (!Array.isArray(skipped)) return out;
  for (const item of skipped) {
    const entry = record(item);
    if (!entry) continue;
    if (typeof entry.stage === "string" && entry.approvedBy === "user") out.add(entry.stage);
  }
  return out;
}

/** 研究闸门：进大纲之前必须有研究记录，或用户确认跳过研究。返回 null 表示放行。 */
export function researchGateFailure(
  runbook: RunbookSnapshot | undefined,
  options: { hasResearchInCall: boolean },
): string | null {
  if (!runbook) return null;
  if (runbook.mode === "fast") return null;
  const count = typeof runbook.researchCount === "number" ? runbook.researchCount : 0;
  if (count > 0 || options.hasResearchInCall) return null;
  if (userApprovedSkips(runbook).has("research")) return null;
  return (
    "还没有记录研究：先用 material_research 查当前会话材料，资料不足时联网入库；或用 web_search / web_fetch 查主题资料，再用 add_research 记下结论与来源" +
    "（source 要写本会话抓取过的 URL、工作区内的文件路径，或写明“用户提供”；有材料时同时保留 materialIds）。" +
    "确实不做外部研究时用 skip_stage stages=[\"research\"] —— 那会弹出确认卡请用户决定。"
  );
}

/** 本调用里打算跳过的受保护阶段。 */
export function guardedSkipStages(operations: readonly Record<string, unknown>[]): string[] {
  const out = new Set<string>();
  for (const operation of operations) {
    if (operation.op !== "skip_stage") continue;
    const stages = Array.isArray(operation.stages) ? operation.stages : [];
    for (const stage of stages) {
      if (typeof stage === "string" && (GUARDED_SKIP_STAGES as readonly string[]).includes(stage)) {
        out.add(stage);
      }
    }
  }
  return [...out];
}

export function skipReason(operations: readonly Record<string, unknown>[]): string {
  for (const operation of operations) {
    if (operation.op !== "skip_stage") continue;
    const reason = typeof operation.reason === "string" ? operation.reason.trim() : "";
    if (reason) return reason.slice(0, 300);
  }
  return "";
}

export function hasOperation(operations: readonly Record<string, unknown>[], op: string): boolean {
  return operations.some((operation) => operation.op === op);
}

/** 本调用是否带了研究记录（同一调用里 add_research + set_outline 顺序执行时别误拦）。 */
export function hasResearchInCall(operations: readonly Record<string, unknown>[]): boolean {
  return operations.some((operation) => {
    if (operation.op !== "add_research") return false;
    const findings = Array.isArray(operation.findings) ? operation.findings : [operation];
    return findings.some((item) => {
      const entry = record(item);
      return Boolean(entry && typeof entry.finding === "string" && entry.finding.trim());
    });
  });
}

/** 本调用是否要把模式切成 fast（等于跳过对齐/研究/大纲/审阅四道闸门）。 */
export function wantsFastMode(operations: readonly Record<string, unknown>[]): boolean {
  return operations.some((operation) => operation.op === "set_mode" && operation.mode === "fast");
}

/**
 * 跳过受保护阶段前问用户。返回 true 表示用户同意。
 * 超时（answer===null）按不同意处理：没点确认的跳过不生效。
 */
export async function confirmSkipStages(params: {
  sessionId: string;
  toolName: string;
  stages: readonly string[];
  reason: string;
  sendEvent: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void;
}): Promise<boolean> {
  const labels = params.stages.map((stage) => STAGE_LABELS[stage] ?? stage).join("、");
  const question = `跳过「${labels}」直接继续吗？${params.reason ? `\n模型给的理由：${params.reason}` : ""}`;
  const answer = await requestUserAnswer({
    sessionId: params.sessionId,
    toolName: params.toolName,
    question,
    mode: "single_choice",
    options: ["跳过这些阶段", "先补上"],
    sendEvent: params.sendEvent,
  });
  return answer === "跳过这些阶段";
}

/** 切 fast 模式同样要用户点：它会把研究、大纲、审阅三道闸门一起放掉。 */
export async function confirmFastMode(params: {
  sessionId: string;
  toolName: string;
  sendEvent: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void;
}): Promise<boolean> {
  const answer = await requestUserAnswer({
    sessionId: params.sessionId,
    toolName: params.toolName,
    question: "改用快速模式吗？快速模式会跳过对齐、研究、大纲确认与视觉审阅，产物不保证可交付。",
    mode: "single_choice",
    options: ["用快速模式", "保持引导模式"],
    sendEvent: params.sendEvent,
  });
  return answer === "用快速模式";
}

/** 只留「本次已获用户确认」的跳过阶段，其余从操作里剔掉——模型伪造的 approvedBy 不进桥接层。 */
export function sanitizeSkipOperations(
  operations: readonly Record<string, unknown>[],
  approvedStages: readonly string[],
): Record<string, unknown>[] {
  return operations.map((operation) => {
    if (operation.op !== "skip_stage") return operation;
    const stages = (Array.isArray(operation.stages) ? operation.stages : [])
      .filter((stage): stage is string => typeof stage === "string")
      .filter((stage) => !(GUARDED_SKIP_STAGES as readonly string[]).includes(stage) || approvedStages.includes(stage));
    const { approvedBy: _forged, ...rest } = operation;
    return {
      ...rest,
      stages,
      approvedBy: "user",
    };
  }).filter((operation) => {
    if (operation.op !== "skip_stage") return true;
    return Array.isArray(operation.stages) && operation.stages.length > 0;
  });
}
