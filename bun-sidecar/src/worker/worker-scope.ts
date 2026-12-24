import { PI_RPC_METHODS } from "../kernel/pi-contract";

export type SessionWorkerMode = "inprocess" | "process";

export function sessionWorkerModeFromEnv(env: Record<string, string | undefined> = process.env): SessionWorkerMode {
  return (env.MAXMA_SESSION_WORKER_MODE ?? "").trim().toLowerCase() === "process" ? "process" : "inprocess";
}

/** Worker 进程绑定的唯一 sessionId；未设置表示普通全量 sidecar 入口。 */
export function workerScopeSessionId(env: Record<string, string | undefined> = process.env): string | undefined {
  const value = env.MAXMA_WORKER_SESSION_ID?.trim();
  return value ? value : undefined;
}

function sameSessionId(a: string, b: string): boolean {
  const strip = (s: string) => s.trim().replace(/-/g, "").toLowerCase();
  return Boolean(strip(a)) && strip(a) === strip(b);
}

export type WorkerScopeDecision =
  | { ok: true }
  | { ok: false; code: "SESSION_SCOPE_MISMATCH"; message: string };

/** 单会话 Worker 归属守卫：任何携带其他 sessionId 的 RPC 一律拒绝执行。 */
export function checkWorkerSessionScope(
  method: string,
  params: unknown,
  scopedSessionId: string | undefined,
): WorkerScopeDecision {
  if (!scopedSessionId) return { ok: true };
  const record = params && typeof params === "object" ? params as Record<string, unknown> : {};
  const candidates: string[] = [];
  for (const key of ["session_id", "sessionId", "resume_session_id"]) {
    if (typeof record[key] === "string" && (record[key] as string).trim()) candidates.push(record[key] as string);
  }
  if (candidates.some((candidate) => !sameSessionId(candidate, scopedSessionId))) {
    return {
      ok: false,
      code: "SESSION_SCOPE_MISMATCH",
      message: `Worker 仅服务会话 ${scopedSessionId}，拒绝执行 ${method} 对其他会话的访问`,
    };
  }
  return { ok: true };
}

/** 是否为单会话 Worker 需要绑定到 scopedSessionId 的会话级方法。 */
export function isWorkerSessionScopedMethod(method: string): boolean {
  return (PI_RPC_METHODS as readonly string[]).includes(method) && method !== "import_session";
}

/** 把 Worker 作用域内会话 RPC 的 session_id 补齐为绑定 id（缺省时）。 */
export function withWorkerSessionScopeParams(params: Record<string, unknown>, scopedSessionId: string): Record<string, unknown> {
  return params.session_id || params.sessionId ? params : { ...params, session_id: scopedSessionId };
}

/** PID 存活探测：signal 0 不发送信号，仅查询进程表（EPERM 视为存活）。 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: string }).code === "EPERM";
  }
}

/** 父进程失联看门狗：父 pid 不存在时触发一次 onOrphaned。 */
export function startParentWatchdog(
  parentPid: number,
  onOrphaned: () => void,
  options: { intervalMs?: number; isAlive?: (pid: number) => boolean } = {},
): () => void {
  const isAlive = options.isAlive ?? isProcessAlive;
  let fired = false;
  const timer = setInterval(() => {
    if (fired || isAlive(parentPid)) return;
    fired = true;
    clearInterval(timer);
    onOrphaned();
  }, options.intervalMs ?? 2000);
  if (typeof timer.unref === "function") timer.unref();
  return () => clearInterval(timer);
}
