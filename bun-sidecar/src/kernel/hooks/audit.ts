/**
 * kernel/hooks/audit.ts — 钩子运行审计。
 *
 * 与工具审计分开写 `api/data/hooks_audit.jsonl`：钩子不是工具，把它塞进
 * `agent_audit.jsonl` 会让"工具决策"查询混入另一类东西。审计失败不影响执行。
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { agentAuditDir } from "../agent-audit";
import { enqueueLogLine, setLogRotationLimit } from "../../../../bun-shared/log-sink";
import type { HookRunRecord } from "./hook-types";

const MAX_AUDIT_BYTES = 8 * 1024 * 1024;

function hooksAuditPath(): string {
  return path.join(agentAuditDir(), "hooks_audit.jsonl");
}

export interface HooksAuditEntry extends HookRunRecord {
  timestamp: string;
  session_id: string;
  tool_name?: string;
  summary?: string;
}

export function recordHookRun(input: {
  sessionId: string;
  toolName?: string;
  summary?: string;
  records: HookRunRecord[];
}): void {
  if (input.records.length === 0) return;
  try {
    const file = hooksAuditPath();
    // 轮转检查下沉到 log-sink 的 flush，不再每条钩子都 stat/rename。
    setLogRotationLimit(file, MAX_AUDIT_BYTES);
    const timestamp = new Date().toISOString();
    const lines = input.records.map((record) => JSON.stringify({
      ...record,
      timestamp,
      session_id: input.sessionId,
      ...(input.toolName ? { tool_name: input.toolName } : {}),
      ...(input.summary ? { summary: input.summary } : {}),
    } satisfies HooksAuditEntry));
    for (const line of lines) enqueueLogLine(file, line);
  } catch (error) {
    console.warn("[hooks] audit write failed:", error);
  }
}
