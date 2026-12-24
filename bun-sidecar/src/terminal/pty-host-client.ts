/**
 * terminal/pty-host-client.ts — pty-host.exe 子进程 JSON Lines 客户端（Node/Bun child_process.spawn）。
 * stdout 只收 JSON 行：控制响应按 id 关联，异步输出事件 event === "pty_output" 派发给监听回调。
 */
import { spawn, type ChildProcess } from "node:child_process";
import * as readline from "node:readline";

export interface PtyOutputEvent {
  sessionKey: string;
  data: Buffer;
  exited: boolean;
  exitCode: number;
}

type Pending = { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

export class PtyHostClient {
  private child: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<(ev: PtyOutputEvent) => void>();
  private deadError: Error | null = null;
  private exitedPromise: Promise<number | null> | null = null;

  constructor(private readonly exePath: string, private readonly cwd?: string) {}

  isAlive(): boolean {
    return Boolean(this.child && this.child.exitCode === null && !this.child.killed && !this.deadError);
  }

  getPid(): number | null {
    return this.child?.pid ?? null;
  }

  onOutput(fn: (ev: PtyOutputEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  startProcess(): Promise<number | null> {
    if (this.child) return this.exitedPromise!;
    this.child = spawn(this.exePath, [], {
      cwd: this.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env },
    });
    const child = this.child;
    child.stderr?.on("data", () => { /* 宿主日志不外泄，防管道积满阻塞 */ });
    this.exitedPromise = new Promise((resolve) => {
      child.on("close", (code) => resolve(code));
    });
    this.rl = readline.createInterface({ input: child.stdout!, crlfDelay: Infinity });
    this.rl.on("line", (line) => this.handleLine(line));
    child.on("error", (err) => this.failAll(err));
    child.on("exit", (code, sig) => {
      this.deadError = new Error(`pty-host 已退出（code=${code}, signal=${sig}）`);
      this.failAll(this.deadError);
    });
    return this.exitedPromise;
  }

  private handleLine(line: string): void {
    if (!line.trim()) return;
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(line) as Record<string, unknown>; } catch { return; }
    if (msg.event === "pty_output") {
      const data = msg.dataBase64 ? Buffer.from(String(msg.dataBase64), "base64") : Buffer.alloc(0);
      const ev: PtyOutputEvent = {
        sessionKey: String(msg.sessionId ?? ""),
        data,
        exited: msg.exited === true,
        exitCode: typeof msg.exitCode === "number" ? msg.exitCode : 0,
      };
      for (const fn of this.listeners) { try { fn(ev); } catch { /* listener 异常不影响宿主读循环 */ } }
      return;
    }
    const id = typeof msg.id === "number" ? msg.id : Number(msg.id);
    if (!Number.isFinite(id)) return;
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    if (msg.ok === false) p.reject(new Error(String(msg.error || "pty-host 操作失败")));
    else p.resolve(msg);
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  request(cmd: string, fields: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<Record<string, unknown>> {
    if (!this.isAlive() || !this.child?.stdin?.writable) return Promise.reject(new Error(this.deadError?.message || "pty-host 未启动"));
    const id = this.nextId++;
    const payload = JSON.stringify({ id, cmd, ...fields }) + "\n";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`pty-host 请求超时：${cmd}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.child!.stdin!.write(payload); } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async dispose(): Promise<void> {
    const child = this.child;
    if (!child) return;
    try { await this.request("exit", {}, 800); } catch { /* 忽略 */ }
    try { child.stdin?.end(); } catch { /* 忽略 */ }
    const closed = this.exitedPromise;
    if (closed) {
      await Promise.race([closed, new Promise((r) => setTimeout(r, 1500))]);
    }
    if (child.exitCode === null && child.pid) {
      try {
        const { execFileSync } = await import("node:child_process");
        execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      } catch { /* 已退出 */ }
    }
    this.rl?.close();
    this.child = null;
    this.failAll(new Error("pty-host 客户端已关闭"));
  }
}
