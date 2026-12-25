/**
 * tools/terminal.ts — Codex 契约持久终端工具（exec_command / write_stdin，参考 shell_spec.rs 参数语义）。
 * 参数契约灵感来自 openai/codex（Apache-2.0）：cmd / workdir / tty / yield_time_ms / max_output_tokens / shell
 * 与 session_id / chars / yield_time_ms；后端执行体为本仓库自有 PtyHost（Win32 ConPTY + Job Object）。
 *
 * 会话通过 numeric session_id 复用：cd / 环境变量修改在同一 session_id 内跨命令保留。
 * 仅按开关与桌面环境注册为 deferred（不进默认活动工具列表，不进无桌面桥探针的常驻/deferred 预算）。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { textResult, type MaxmaToolDescriptor, type MaxmaToolResult } from "./descriptor";
import { PtyHostClient } from "../terminal/pty-host-client";

const MAX_ACTIVE_SESSIONS = 16;
const MAX_RAW_OUTPUT_CHARS = 65_536; // 单次回传模型上限硬顶 64KB
const MAX_STORED_CHARS = 512 * 1024;
const DEFAULT_YIELD_MS = 1_000;
const WRITE_DEFAULT_YIELD_MS = 250;

interface TermSession {
  sessionId: number;
  key: string;
  tty: boolean;
  shell: string;
  cwd: string;
  buf: string;
  readPos: number;
  exited: boolean;
  exitCode: number | null;
  lastOutputAt: number;
  createdAt: number;
  waiters: Set<() => void>;
}

export function resolvePtyHostExe(): string | null {
  const explicit = process.env.MAXMA_PTY_HOST_PATH;
  if (explicit && fs.existsSync(explicit)) return explicit;
  const candidates: string[] = [];
  if (process.env.MAXMA_BUNDLE_DIR) candidates.push(path.join(process.env.MAXMA_BUNDLE_DIR, "helper", "pty-host.exe"));
  const starts = [process.cwd(), import.meta.dir];
  for (const s of starts) {
    let cur = s;
    for (let i = 0; i < 5; i++) {
      candidates.push(path.join(cur, "dist", "electron-runtime", "helper", "pty-host.exe"));
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  for (const c of candidates) { if (c && fs.existsSync(c)) return c; }
  return null;
}

function stripAnsi(s: string): string {
  return s
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[=>]/g, "")
    .replace(/\r/g, "");
}

function clampInt(v: unknown, fallback: number, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function truncateOutput(s: string, maxOutputTokens: unknown): string {
  const maxChars = Math.min(MAX_RAW_OUTPUT_CHARS, Math.max(512, clampInt(maxOutputTokens, 4000, 64, 16384) * 4));
  if (s.length <= maxChars) return s;
  const keep = Math.max(256, maxChars - 100);
  return s.slice(0, keep) + `\n...[输出已截断，总长度 ${s.length} 字符，仅显示前 ${keep} 字符]`;
}

function stripPromptPrefix(line: string): string {
  return line.replace(/^\s*PS\s+[^>\r\n]*>\s?/, "");
}

function cleanExecOutput(raw: string, markerToken: string, markerRe: RegExp, cmd: string): string {
  const lines = stripAnsi(raw).split("\n");
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (markerRe.test(lines[i]!.trim())) { end = i; break; }
  }
  const echoSet = new Set(cmd.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  const kept: string[] = [];
  for (let i = 0; i < end; i++) {
    const rawLine = lines[i]!;
    if (rawLine.includes(markerToken)) continue; // 输入回显里的哨兵命令行
    if (rawLine.includes("OutputEncoding=[System.Text.Encoding]::UTF8")) continue; // shell 初始化命令回显
    const unprefixed = stripPromptPrefix(rawLine);
    if (!unprefixed.trim() && rawLine !== unprefixed) continue; // 纯提示符行
    if (echoSet.has(unprefixed.trim())) continue; // 命令行回显
    kept.push(unprefixed);
  }
  return kept.join("\n").replace(/^\n+/, "").replace(/\n+$/, "");
}

function escapeReFor(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export class TerminalSessionManager {
  private client: PtyHostClient | null = null;
  private clientExePath = "";
  private clientStart: Promise<unknown> | null = null;
  private sessions = new Map<number, TermSession>();
  private nextSessionId = 1;
  private readonly decoders = new Map<number, TextDecoder>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly idleHostMs: number;

  constructor(private readonly opts: { exePath?: string | null; cwd?: string; now?: () => number; idleHostMs?: number; onIdleEmpty?: () => void } = {}) {
    this.idleHostMs = Math.max(0, opts.idleHostMs ?? 60_000);
  }

  isHostRunning(): boolean { return Boolean(this.client?.isAlive()); }

  private clearIdleTimer(): void {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
  }

  /** 会话表为空后空闲一段时间自动关闭 pty-host.exe 并回调从注册表移除，避免每个会话常驻一个孤儿宿主进程。 */
  private scheduleIdleHostClose(): void {
    if (this.idleTimer || this.sessions.size > 0 || !this.client) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.sessions.size > 0) return;
      const c = this.client;
      this.client = null;
      this.clientStart = null;
      void (c ? c.dispose().catch(() => {}) : Promise.resolve()).then(() => this.opts.onIdleEmpty?.());
    }, this.idleHostMs);
    this.idleTimer.unref?.();
  }

  private async ensureClient(): Promise<PtyHostClient> {
    this.clearIdleTimer();
    const exe = this.opts.exePath !== undefined ? this.opts.exePath : resolvePtyHostExe();
    if (!exe || !fs.existsSync(exe)) throw Object.assign(new Error("未找到 pty-host.exe（请先运行 node scripts/build-pty-host.mjs 或使用完整桌面运行时）"), { code: "PTY_HOST_MISSING" });
    if (this.client && this.client.isAlive()) return this.client;
    if (this.clientStart) await this.clientStart.catch(() => null);
    if (this.client && this.client.isAlive() && this.clientExePath === exe) return this.client;
    if (this.client) await this.client.dispose().catch(() => {});
    const c = new PtyHostClient(exe, this.opts.cwd);
    this.client = c;
    this.clientExePath = exe;
    c.onOutput((ev) => this.handleOutput(ev.sessionKey, ev.data, ev.exited, ev.exitCode));
    this.clientStart = Promise.resolve(c.startProcess());
    return c;
  }

  private handleOutput(key: string, data: Buffer, exited: boolean, exitCode: number): void {
    for (const s of this.sessions.values()) {
      if (s.key !== key) continue;
      if (data.length > 0) {
        let dec = this.decoders.get(s.sessionId);
        if (!dec) { dec = new TextDecoder("utf-8"); this.decoders.set(s.sessionId, dec); }
        s.buf += dec.decode(data, { stream: true });
        if (s.buf.length > MAX_STORED_CHARS) {
          const drop = s.buf.length - MAX_STORED_CHARS;
          s.buf = s.buf.slice(drop);
          s.readPos = Math.max(0, s.readPos - drop);
        }
        s.lastOutputAt = Date.now();
      }
      if (exited) {
        s.exited = true;
        s.exitCode = exitCode;
      }
      const ws = [...s.waiters];
      s.waiters.clear();
      for (const w of ws) w();
    }
  }

  private sleepOrOutput(s: TermSession, ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0 || s.exited) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        s.waiters.delete(finish);
        signal?.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      timer.unref?.();
      s.waiters.add(finish);
      signal?.addEventListener("abort", finish, { once: true });
    });
  }

  private drainSession(s: TermSession): string {
    const raw = s.buf.slice(s.readPos);
    s.readPos = s.buf.length;
    return stripAnsi(raw).trim();
  }

  private findMarkerInDelta(s: TermSession, markerRe: RegExp): boolean {
    const lines = stripAnsi(s.buf.slice(s.readPos)).split("\n");
    for (const line of lines) { if (markerRe.test(line.trim())) return true; }
    return false;
  }

  /** 等待输出直到超时、会话退出或「有输出后安静 quietMs 毫秒」提前收敛。 */
  private async waitForSettle(s: TermSession, maxMs: number, quietMs: number, signal?: AbortSignal): Promise<void> {
    if (maxMs <= 0) return;
    const deadline = Date.now() + maxMs;
    let sawOutputAt = 0;
    while (Date.now() < deadline && !s.exited) {
      const now = Date.now();
      if (s.buf.length > s.readPos) {
        if (!sawOutputAt) sawOutputAt = s.lastOutputAt || now;
        else if (now - Math.max(sawOutputAt, s.lastOutputAt) >= quietMs) return;
      }
      await this.sleepOrOutput(s, Math.min(40, Math.max(5, deadline - now)), signal);
    }
  }

  private cleanWriteStdinOutput(raw: string, chars: string): string {
    const echoSet = new Set(chars.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    const lines = stripAnsi(raw).split("\n");
    const out: string[] = [];
    for (const rawLine of lines) {
      if (rawLine.includes('echo __MM_END_') || /^__MM_END_[A-Za-z0-9]+__\s*$/.test(rawLine.trim())) continue;
      const unprefixed = stripPromptPrefix(rawLine);
      if (!unprefixed.trim() && rawLine !== unprefixed) continue;
      if (echoSet.has(unprefixed.trim())) continue;
      out.push(unprefixed);
    }
    return out.join("\n").replace(/^\n+/, "").replace(/\s+$/, "");
  }

  private pruneSessions(): void {
    for (const [id, s] of this.sessions) {
      if (s.exited) { this.sessions.delete(id); this.decoders.delete(id); }
    }
    while (this.sessions.size >= MAX_ACTIVE_SESSIONS) {
      const oldestId = this.sessions.keys().next().value as number | undefined;
      if (oldestId === undefined) break;
      void this.killSession(oldestId);
    }
  }

  async execCommand(params: Record<string, unknown>, signal?: AbortSignal): Promise<MaxmaToolResult> {
    const cmd = typeof params.cmd === "string" ? params.cmd : "";
    if (!cmd.trim()) return textResult("cmd 必须是非空字符串命令。", { ok: false, code: "INVALID_ARGS" });
    if (cmd.length > 8000) return textResult("cmd 过长（上限 8000 字符）。", { ok: false, code: "INVALID_ARGS" });
    const cwd = typeof params.workdir === "string" && params.workdir.trim() ? params.workdir.trim() : (this.opts.cwd || process.cwd());
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      return textResult(`工作目录不存在：${cwd}`, { ok: false, code: "INVALID_WORKDIR" });
    }
    const tty = params.tty !== false; // 默认使用 ConPTY 持久交互 shell，与 Codex tty 交互体验一致；显式 false 走匿名管道
    const shell = typeof params.shell === "string" && params.shell.trim() ? params.shell.trim() : "powershell.exe";
    if (/[\r\n"]/.test(shell) || shell.length > 260) return textResult("shell 名称非法", { ok: false, code: "INVALID_ARGS" });
    const yieldMs = clampInt(params.yield_time_ms, DEFAULT_YIELD_MS, 0, 30_000);
    this.pruneSessions();
    const sid = this.nextSessionId++;
    const key = String(sid);
    let client: PtyHostClient;
    try {
      client = await this.ensureClient();
      const s: TermSession = { sessionId: sid, key, tty, shell, cwd, buf: "", readPos: 0, exited: false, exitCode: null, lastOutputAt: 0, createdAt: Date.now(), waiters: new Set() };
      this.sessions.set(sid, s);
      this.decoders.set(sid, new TextDecoder("utf-8"));
      try {
        await client.request("start", { sessionId: sid, shell, cwd, tty, cols: 120, rows: 30 }, 15_000);
      } catch (err) {
        this.sessions.delete(sid);
        throw err;
      }
      // 等到真正的 PowerShell 首提示符（PS ...>）且安静 ≥120ms 后再排空（ConPTY 冷启动会先吐 ANSI 清屏序列再出提示符）
      const bootDeadline = Date.now() + 3000;
      while (Date.now() < bootDeadline && !s.exited) {
        const plain = stripAnsi(s.buf);
        const quietFor = Date.now() - s.lastOutputAt;
        if (/PS\s+[A-Za-z]:[^>\r\n]*>/.test(plain) && quietFor >= 120) break;
        await this.sleepOrOutput(s, 40, signal);
      }
      s.readPos = s.buf.length;
      s.buf = "";
      s.readPos = 0;
      if (s.exited) return textResult(`shell 启动即退出（exit_code=${s.exitCode}）`, { ok: false, code: "SHELL_EXITED", session_id: sid });

      const nonce = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
      const markerToken = `__MM_END_${nonce}__`;
      const markerRe = new RegExp(`^${escapeReFor(markerToken)}$`);
      const lineEnd = tty ? "\r" : "\n";
      const isCmdShell = /(^|\\|\/)cmd(\.exe)?$/i.test(shell);
      const cmdSingleLine = cmd.trim().replace(/\r?\n/g, "; ");
      // 单行包装：shell 一次读完整行后再执行 cmd，交互命令（如 Read-Host）绝不会把预排队的哨兵行吃掉
      const wrapped = isCmdShell ? `${cmdSingleLine} & echo ${markerToken}` : `& { ${cmdSingleLine} }; echo ${markerToken}`;
      const payload = wrapped + lineEnd;
      await client.request("write", { sessionId: sid, text: payload }, 10_000);

      const deadline = Date.now() + yieldMs;
      let foundMarker = false;
      while (Date.now() < deadline && !s.exited) {
        if (this.findMarkerInDelta(s, markerRe)) { foundMarker = true; break; }
        await this.sleepOrOutput(s, Math.min(80, Math.max(10, deadline - Date.now())), signal);
      }
      if (!foundMarker && this.findMarkerInDelta(s, markerRe)) foundMarker = true;
      const output = truncateOutput(cleanExecOutput(s.buf.slice(s.readPos), markerToken, markerRe, cmd), params.max_output_tokens);
      s.readPos = s.buf.length;
      if (s.exited) {
        return textResult(output || `(会话已退出，无输出)`, { ok: true, output, session_id: sid, exit_code: s.exitCode ?? 0, tty });
      }
      if (foundMarker) {
        return textResult(output, { ok: true, output, session_id: sid, exit_code: 0, tty });
      }
      return textResult(output, { ok: true, session_id: sid, output, running: true, tty });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return textResult(`exec_command 失败：${msg}`, { ok: false, code: (err as { code?: string })?.code || "PTY_ERROR" });
    }
  }

  async writeStdin(params: Record<string, unknown>, signal?: AbortSignal): Promise<MaxmaToolResult> {
    const sessionId = Number(params.session_id);
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      return textResult("session_id 必须是正整数（由 exec_command 返回）。", { ok: false, code: "INVALID_ARGS" });
    }
    const s = this.sessions.get(sessionId);
    if (!s) return textResult(`会话 session_id=${sessionId} 不存在或已关闭。`, { ok: false, code: "SESSION_NOT_FOUND" });
    const chars = typeof params.chars === "string" ? params.chars : "";
    const yieldMs = clampInt(params.yield_time_ms, WRITE_DEFAULT_YIELD_MS, 0, 30_000);
    try {
      if (chars.length > 0 && !s.exited) {
        if (chars.length > 32_768) return textResult("chars 单次最多 32768 字符。", { ok: false, code: "INVALID_ARGS" });
        const client = await this.ensureClient();
        // ConPTY 交互行输入（如 Read-Host）只认 CR/CRLF 回车；统一规范行尾为 CRLF 兼容命令行与交互读取
        const toWrite = s.tty ? chars.replace(/\r\n|\r|\n/g, "\r\n") : chars;
        await client.request("write", { sessionId, text: toWrite }, 10_000);
      }
      if (!s.exited && yieldMs > 0) {
        if (chars.length > 0) await this.waitForSettle(s, yieldMs, 120, signal);
        else await this.sleepOrOutput(s, yieldMs, signal);
      }
      const output = truncateOutput(this.cleanWriteStdinOutput(s.buf.slice(s.readPos), chars), params.max_output_tokens);
      s.readPos = s.buf.length;
      if (s.exited) {
        const code = s.exitCode ?? 0;
        this.sessions.delete(sessionId);
        this.decoders.delete(sessionId);
        if (this.sessions.size === 0) this.scheduleIdleHostClose();
        return textResult(output, { ok: true, session_id: sessionId, output, exit_code: code });
      }
      return textResult(output, { ok: true, session_id: sessionId, output });
    } catch (err) {
      return textResult(`write_stdin 失败：${err instanceof Error ? err.message : String(err)}`, { ok: false, code: "PTY_ERROR" });
    }
  }

  activeCount(): number { return this.sessions.size; }
  listSessions(): Array<{ sessionId: number; pidAlive: boolean; exited: boolean; tty: boolean }> {
    return [...this.sessions.values()].map((s) => ({ sessionId: s.sessionId, pidAlive: !s.exited, exited: s.exited, tty: s.tty }));
  }

  async killSession(sessionId: number): Promise<boolean> {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    this.sessions.delete(sessionId);
    this.decoders.delete(sessionId);
    try { if (this.client?.isAlive()) await this.client.request("kill", { sessionId }, 3000); } catch { /* 忽略 */ }
    if (this.sessions.size === 0) this.scheduleIdleHostClose();
    return true;
  }

  async dispose(): Promise<void> {
    this.clearIdleTimer();
    const ids = [...this.sessions.keys()];
    for (const id of ids) await this.killSession(id);
    this.clearIdleTimer();
    const c = this.client;
    this.client = null;
    this.clientStart = null;
    if (c) await c.dispose().catch(() => {});
  }
}

let sharedManager: TerminalSessionManager | null = null;
const sessionManagers = new Map<string, TerminalSessionManager>();

function getSharedManager(): TerminalSessionManager {
  if (!sharedManager) sharedManager = new TerminalSessionManager();
  return sharedManager;
}

function defaultIdleHostMs(): number {
  const n = Number(process.env.MAXMA_TERMINAL_IDLE_HOST_MS);
  return Number.isFinite(n) && n >= 0 ? n : 60_000;
}

export function getSessionTerminalManager(sessionKey: string, cwd?: string): TerminalSessionManager {
  const key = sessionKey || "__default__";
  let m = sessionManagers.get(key);
  if (!m) {
    // 上限 8 个常驻管理器：满员时优先回收已经没有终端会话的最老空闲管理器。
    while (sessionManagers.size >= 8) {
      const idleEntry = [...sessionManagers.entries()].find(([, mgr]) => mgr.activeCount() === 0);
      if (!idleEntry) break;
      sessionManagers.delete(idleEntry[0]);
      void idleEntry[1].dispose().catch(() => {});
    }
    const created = new TerminalSessionManager({
      cwd,
      idleHostMs: defaultIdleHostMs(),
      onIdleEmpty: () => { if (sessionManagers.get(key) === created) sessionManagers.delete(key); },
    });
    m = created;
    sessionManagers.set(key, created);
  }
  return m;
}

export async function resetSharedTerminalManagerForTests(): Promise<void> {
  const all = [...sessionManagers.values()];
  sessionManagers.clear();
  const m = sharedManager;
  sharedManager = null;
  if (m) all.push(m);
  await Promise.all(all.map((x) => x.dispose().catch(() => {})));
}

export function execCommandTool(manager?: TerminalSessionManager, defaultCwd?: string): MaxmaToolDescriptor {
  const mgr = manager ?? getSharedManager();
  return {
    name: "exec_command",
    label: "持久终端执行",
    description: "在持久终端会话中执行命令；未完成时返回 session_id 供 write_stdin 继续交互，会话保留目录与环境变量。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["cmd"],
      properties: {
        cmd: { type: "string", description: "要执行的命令字符串" },
        workdir: { type: "string", description: "工作目录绝对路径（可选）" },
        tty: { type: "boolean", description: "true 用 ConPTY 交互终端（默认），false 用普通管道" },
        yield_time_ms: { type: "integer", minimum: 0, maximum: 30000, description: "最长等待毫秒数（默认1000）" },
        max_output_tokens: { type: "integer", minimum: 64, maximum: 16384, description: "输出预算（粗估，上限64KB）" },
        shell: { type: "string", description: "shell 可执行名（默认 powershell.exe）" },
      },
    },
    approval: "write",
    async execute(_toolCallId, params, signal) {
      const p = defaultCwd && params.workdir === undefined ? { ...params, workdir: defaultCwd } : params;
      return mgr.execCommand(p, signal);
    },
  };
}

export function writeStdinTool(manager?: TerminalSessionManager): MaxmaToolDescriptor {
  const mgr = manager ?? getSharedManager();
  return {
    name: "write_stdin",
    label: "终端输入与轮询",
    description: "向 exec_command 返回的 session_id 写入 chars（执行命令需自带换行），或纯轮询增量输出。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["session_id"],
      properties: {
        session_id: { type: "integer", minimum: 1, description: "exec_command 返回的会话编号" },
        chars: { type: "string", description: "写入字符（留空则只读取已有输出）" },
        yield_time_ms: { type: "integer", minimum: 0, maximum: 30000, description: "写入后等待毫秒（默认250）" },
        max_output_tokens: { type: "integer", minimum: 64, maximum: 16384, description: "输出预算（粗估，上限64KB）" },
      },
    },
    approval: "write",
    async execute(_toolCallId, params, signal) {
      return mgr.writeStdin(params, signal);
    },
  };
}
