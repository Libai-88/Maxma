/**
 * services/command-runner.ts — 工作区命令运行器（P2，无 TTY）。
 *
 * 不是终端：不分配 PTY、不保持交互会话。每次运行都是一次性进程，
 * cwd 固定为已授权工作区根，超时或输出超限会杀进程树。该接口只允许
 * loopback；UI 默认关闭，用户显式启用后才发请求。
 *
 * M1/T3：命令先过 `evaluateCommand`（路径/网络/危险命令策略），子进程环境
 * 从白名单重建。它仍不是 OS 级沙箱；文档必须如实标注。
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import type { WorkspaceRoot } from "./workspace-store";
import { evaluateCommand, sanitizedEnv } from "./command-sandbox";

export class CommandPolicyError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "CommandPolicyError";
  }
}

export interface CommandResult {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  truncated: boolean;
  /** 用户主动停止（而非超时或输出超限）。 */
  cancelled: boolean;
  durationMs: number;
}

export interface RunWorkspaceCommandOptions {
  allowNetwork?: boolean;
  /** 客户端生成的运行 ID，供 cancelWorkspaceCommand 主动停止。 */
  runId?: string;
  /** 请求连接断开时同步终止子进程树。 */
  signal?: AbortSignal;
}

const MAX_COMMAND_LENGTH = 2000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 120_000;
const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;
const activeRuns = new Map<string, () => void>();

export function isValidRunId(value: unknown): value is string {
  return typeof value === "string" && RUN_ID_PATTERN.test(value);
}

/** 停止指定运行；返回 false 表示该运行已结束或不存在。 */
export function cancelWorkspaceCommand(runId: string): boolean {
  const cancel = activeRuns.get(runId);
  if (!cancel) return false;
  cancel();
  return true;
}

function appendCapped(current: string, chunk: string): { text: string; truncated: boolean } {
  const next = current + chunk;
  if (Buffer.byteLength(next, "utf8") <= MAX_OUTPUT_BYTES) return { text: next, truncated: false };
  let used = 0;
  let end = 0;
  for (const ch of next) {
    const size = Buffer.byteLength(ch, "utf8");
    if (used + size > MAX_OUTPUT_BYTES) break;
    used += size;
    end += ch.length;
  }
  return { text: next.slice(0, end), truncated: true };
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } else {
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    try { process.kill(pid, "SIGKILL"); } catch { /* best effort */ }
  }
}

export function runWorkspaceCommand(
  root: WorkspaceRoot,
  command: string,
  timeoutMs?: number,
  options: RunWorkspaceCommandOptions = {},
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    if (typeof command !== "string" || !command.trim()) {
      reject(new Error("命令不能为空"));
      return;
    }
    if (command.length > MAX_COMMAND_LENGTH) {
      reject(new Error(`命令过长（上限 ${MAX_COMMAND_LENGTH} 字符）`));
      return;
    }
    if (options.runId !== undefined && !isValidRunId(options.runId)) {
      reject(new Error("运行 ID 不合法"));
      return;
    }
    if (!fs.existsSync(root.realpath)) {
      reject(new Error("工作区根不存在或不可访问"));
      return;
    }
    const policy = evaluateCommand(root, command, options);
    if (!policy.allowed) {
      reject(new CommandPolicyError(policy.code ?? "COMMAND_DENIED", policy.reason ?? "命令被安全策略拒绝"));
      return;
    }
    if (options.signal?.aborted) {
      resolve({
        command,
        stdout: "",
        stderr: "",
        exitCode: null,
        signal: null,
        timedOut: false,
        truncated: false,
        cancelled: true,
        durationMs: 0,
      });
      return;
    }
    const timeout = Math.min(MAX_TIMEOUT_MS, Math.max(1000, timeoutMs ?? DEFAULT_TIMEOUT_MS));
    const started = Date.now();
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const child = spawn(command, {
      cwd: root.realpath,
      shell: true,
      windowsHide: true,
      detached: process.platform !== "win32",
      env: sanitizedEnv(root),
    });

    const cancelRun = () => {
      if (settled || timedOut || truncated) return;
      cancelled = true;
      killTree(child.pid);
    };
    const onAbort = () => cancelRun();
    if (options.runId) activeRuns.set(options.runId, cancelRun);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();

    const cleanup = () => {
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (options.runId && activeRuns.get(options.runId) === cancelRun) activeRuns.delete(options.runId);
    };

    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killTree(child.pid);
    }, timeout);

    child.stdout?.on("data", (data: Buffer) => {
      const result = appendCapped(stdout, data.toString("utf8"));
      stdout = result.text;
      if (result.truncated) {
        truncated = true;
        killTree(child.pid);
      }
    });
    child.stderr?.on("data", (data: Buffer) => {
      const result = appendCapped(stderr, data.toString("utf8"));
      stderr = result.text;
      if (result.truncated) {
        truncated = true;
        killTree(child.pid);
      }
    });
    child.on("error", (error) => {
      cleanup();
      reject(error);
    });
    child.on("close", (code, signal) => {
      cleanup();
      resolve({
        command,
        stdout,
        stderr,
        exitCode: code,
        signal,
        timedOut,
        truncated,
        cancelled,
        durationMs: Date.now() - started,
      });
    });
  });
}
