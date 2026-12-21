/**
 * routes/mcp-test.ts — POST /api/mcp/test-connection
 * （api/routes/mcp_test.py 的 Bun 直译，阶段二 2.4b；R11-8 升级为真实握手）。
 *
 * stdio：命令白名单 + 拒绝 shell 元字符 → 启动子进程 → 真正跑一遍
 * `initialize` + `tools/list`，而不是“5 秒没崩就算成功”。失败时把 stderr
 * 尾部带回前端，Windows 上 `npx`/`.cmd` 的退出原因终于可见。
 * streamable_http：URL 校验 + 手动跟随重定向并逐跳复检 + 2xx 才视为可达。
 */

import { Hono, type Context } from "hono";

import { McpHttpError, validateEnvVars } from "./mcp-validation";
import { findEntry, loadRaw } from "./mcp/store";
import { validateProviderBaseUrl } from "./providers/url-policy";

// 子进程环境变量白名单——仅透传系统必需变量
const ALLOWED_ENV_KEYS = new Set([
  "PATH", "TEMP", "TMP", "COMSPEC", "PATHEXT", "SYSTEMROOT", "WINDIR",
]);

  // 兼容保留：测试子进程仍使用独立入口，但所有进程统一校验完整黑名单。
  const FORBIDDEN_ENV_KEYS = new Set([
    "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES",
    "NODE_OPTIONS", "PYTHONPATH", "PYTHONSTARTUP", "BUN_OPTIONS",
  ]);

// 命令白名单（大小写不敏感）
const ALLOWED_COMMANDS = new Set([
  "npx", "node", "npm", "uvx", "uv", "python", "python3", "py", "bun", "deno", "docker",
]);

const COMMAND_NAME_RE = /^[A-Za-z0-9_.\-]+$/;

const INIT_TIMEOUT_MS = 20_000;
const LIST_TIMEOUT_MS = 10_000;
const STDERR_TAIL_BYTES = 8 * 1024;

interface TestResponse {
  success: boolean;
  error: string | null;
  resolved_command: string;
  /** 真实握手后拿到的工具数；连接失败时不返回。 */
  tool_count?: number;
  /** 服务器 self-report（initialize result.serverInfo）。 */
  server_name?: string;
  protocol_version?: string;
  /** 失败诊断：子进程 stderr 尾部。 */
  stderr_tail?: string;
  /** 给 Windows 用户的下一步建议。 */
  hint?: string;
}

/** Python repr 风格字符串（'rm'；含单引号时用双引号）。 */
function pyRepr(s: string): string {
  return s.includes("'") && !s.includes('"') ? `"${s}"` : `'${s}'`;
}

/** Python list repr 风格（['a', 'b']）。 */
function pyListRepr(items: string[]): string {
  return `[${items.map(pyRepr).join(", ")}]`;
}

/** 校验命令并返回 basename（拒绝空/非法字符/白名单外）。 */
function resolveCommand(raw: string): { ok: true; name: string } | { ok: false; error: string } {
  if (!raw || !raw.trim()) return { ok: false, error: "command 不能为空" };
  const name = raw.trim().split(/[\\/]/).pop()!;
  if (!COMMAND_NAME_RE.test(name)) {
    return { ok: false, error: `命令名含非法字符: ${pyRepr(name)}（仅允许字母数字、下划线、短横线、点）` };
  }
  if (!ALLOWED_COMMANDS.has(name.toLowerCase())) {
    return { ok: false, error: `命令 ${pyRepr(name)} 不在白名单中，允许: ${pyListRepr([...ALLOWED_COMMANDS].sort())}` };
  }
  return { ok: true, name };
}

/** 校验 args——拒绝控制字符与 shell 元字符。 */
function validateArgs(args: unknown[]): { ok: true; cleaned: string[] } | { ok: false; error: string } {
  const forbidden = ["\n", "\r", "\x00"];
  const shellMeta = /[`$|;&<>]/;
  const cleaned: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (typeof a !== "string") return { ok: false, error: `args[${i}] 必须是字符串` };
    if (forbidden.some((ch) => a.includes(ch))) return { ok: false, error: `args[${i}] 含控制字符（换行/NUL）` };
    if (shellMeta.test(a)) return { ok: false, error: `args[${i}] 含 shell 元字符 (\`$|;&<>)` };
    cleaned.push(a);
  }
  return { ok: true, cleaned };
}

/** 构造子进程 env：系统白名单变量 + 用户 env（过滤黑名单）。 */
function buildEnv(userEnv: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && ALLOWED_ENV_KEYS.has(k.toUpperCase())) env[k] = v;
  }
  for (const [k, v] of Object.entries(userEnv ?? {})) {
    if (!FORBIDDEN_ENV_KEYS.has(k.toUpperCase())) env[k] = v;
  }
  return env;
}

/**
 * Windows 的 `npx` 实际是 `npx.cmd`。Bun.spawn 在 Windows 上能直接执行
 * `.cmd`（实测），所以不要套 cmd.exe——套了反而会因 `/s /c` 的引号规则
 * 把命令路径当字符串（R11-8 真实探测踩到的就是这一层）。
 */
function spawnArgv(name: string, args: string[]): string[] {
  const resolved = (typeof Bun.which === "function" ? Bun.which(name) : null) ?? name;
  return [resolved, ...args];
}

type RpcMessage = { id?: unknown; result?: Record<string, unknown>; error?: { message?: string; code?: number } };

/** 逐行读 JSON-RPC；MCP stdio 的帧就是一行一个 JSON。 */
function createLineReader(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let buffer = "";
  const queue: RpcMessage[] = [];
  const waiters: Array<{ resolve: (m: RpcMessage) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }> = [];
  let ended = false;
  let failure: Error | null = null;

  const settle = (fn: (w: (typeof waiters)[number]) => void) => {
    const waiter = waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      fn(waiter);
    }
  };

  void (async () => {
    try {
      for await (const chunk of stream) {
        buffer += decoder.decode(chunk, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) {
            try {
              queue.push(JSON.parse(line) as RpcMessage);
            } catch {
              // 非 JSON 输出（进度条、警告）忽略；真正的错误在 stderr。
            }
          }
          newline = buffer.indexOf("\n");
        }
        while (queue.length > 0 && waiters.length > 0) {
          settle((w) => w.resolve(queue.shift()!));
        }
      }
    } catch (err) {
      failure = err instanceof Error ? err : new Error(String(err));
    } finally {
      ended = true;
      while (waiters.length > 0) {
        settle((w) => w.reject(failure ?? new Error("MCP 子进程已退出")));
      }
    }
  })();

  return {
    next(timeoutMs: number): Promise<RpcMessage> {
      if (queue.length > 0) return Promise.resolve(queue.shift()!);
      if (failure) return Promise.reject(failure);
      if (ended) return Promise.reject(new Error("MCP 子进程已退出"));
      return new Promise<RpcMessage>((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.resolve === resolve);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error(`等待 MCP 响应超时（${timeoutMs}ms）`));
        }, timeoutMs);
        waiters.push({ resolve, reject, timer });
      });
    },
  };
}

async function readStderr(stream: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  try {
    for await (const chunk of stream) {
      text += decoder.decode(chunk, { stream: true });
      if (text.length > STDERR_TAIL_BYTES * 2) text = text.slice(-STDERR_TAIL_BYTES);
    }
  } catch {
    /* 进程被 kill 时流会报错，保留已读部分 */
  }
  return text.slice(-STDERR_TAIL_BYTES).trim();
}

function windowsHint(command: string, stderr: string): string | undefined {
  if (process.platform !== "win32") return undefined;
  if (/is not recognized|不是内部或外部命令|ENOENT|not found/i.test(stderr)) {
    return command.toLowerCase() === "npx" || command.toLowerCase() === "npm"
      ? "Windows 上 npx/npm 是 .cmd 包装；Maxma 会优先用 cmd.exe 启动。若仍失败，请确认 Node.js 已安装并在 PATH 中。"
      : "命令未找到：请确认已安装并在 PATH 中（Windows 下 .cmd/.bat 包装需要 cmd.exe）。";
  }
  if (/EACCES|permission denied/i.test(stderr)) {
    return "命令没有执行权限：请检查文件权限，或改用绝对路径对应的已安装命令。";
  }
  return undefined;
}

export function createMcpTestRoutes(): Hono {
  const app = new Hono();

  app.post("/api/mcp/test-connection", async (c: Context) => {
    const requested = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const serverId = typeof requested.server_id === "string" ? requested.server_id.trim() : "";
    let body: Record<string, unknown> = requested;
    if (serverId) {
      const stored = findEntry(loadRaw(), serverId);
      if (!stored) {
        return c.json({
          success: false,
          error: `MCP 服务器 '${serverId}' 不存在`,
          resolved_command: "",
        } satisfies TestResponse, 404);
      }
      body = stored;
    }
    const transport = typeof body.transport === "string" ? body.transport : "stdio";
    const command = typeof body.command === "string" ? body.command : "";
    const args = Array.isArray(body.args) ? body.args : [];
    const env = body.env && typeof body.env === "object" && !Array.isArray(body.env)
      ? (body.env as Record<string, string>)
      : {};
    const headers = body.headers && typeof body.headers === "object" && !Array.isArray(body.headers)
      ? body.headers as Record<string, unknown>
      : {};
    const url = typeof body.url === "string" ? body.url : "";
    try {
      validateEnvVars(env);
    } catch (err) {
      if (err instanceof McpHttpError) {
        return c.json({ success: false, error: err.detail, resolved_command: "" } satisfies TestResponse, 400);
      }
      throw err;
    }

    // Pi 当前仅支持 stdio 与 streamable_http。
    if (transport !== "stdio" && transport !== "streamable_http") {
      return c.json({ success: false, error: "不支持的 transport：仅支持 stdio 或 streamable_http", resolved_command: "" } satisfies TestResponse, 400);
    }

    // URL 类传输
    if (transport === "streamable_http") {
      const trimmed = url.trim();
      if (!trimmed) {
        return c.json({ success: false, error: "缺少服务器 URL", resolved_command: "" } satisfies TestResponse);
      }
      if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
        return c.json({ success: false, error: "URL 必须以 http:// 或 https:// 开头", resolved_command: "" } satisfies TestResponse);
      }
      const requestHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(headers)) {
        if (!key.trim() || typeof value !== "string") continue;
        if (value === "[REDACTED]") {
          return c.json({
            success: false,
            error: `请求头 ${key} 是脱敏占位符，无法用于连接测试`,
            resolved_command: trimmed,
          } satisfies TestResponse);
        }
        requestHeaders[key] = value;
      }
      const validateHop = (rawUrl: string): URL | null => {
        if (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://")) return null;
        try {
          return new URL(validateProviderBaseUrl(rawUrl));
        } catch {
          return null;
        }
      };
      const initial = validateHop(trimmed);
      if (!initial) {
        return c.json({
          success: false,
          error: "URL 不合法或指向受限地址",
          resolved_command: trimmed,
        } satisfies TestResponse);
      }
      try {
        let current = initial.toString();
        const initialOrigin = initial.origin;
        for (let hop = 0; hop < 5; hop += 1) {
          const currentUrl = validateHop(current);
          if (!currentUrl) {
            return c.json({
              success: false,
              error: "重定向目标不合法或指向受限地址",
              resolved_command: trimmed,
            } satisfies TestResponse);
          }
          const sameOrigin = currentUrl.origin === initialOrigin;
          const response = await fetch(currentUrl.toString(), {
            method: "GET",
            redirect: "manual",
            signal: AbortSignal.timeout(5_000),
            ...(sameOrigin && Object.keys(requestHeaders).length > 0 ? { headers: requestHeaders } : {}),
          });
          if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get("location");
            try { await response.body?.cancel(); } catch { /* body already closed */ }
            if (!location) {
              return c.json({
                success: false,
                error: "重定向缺少 Location",
                resolved_command: trimmed,
              } satisfies TestResponse);
            }
            try {
              current = new URL(location, currentUrl).toString();
            } catch {
              return c.json({
                success: false,
                error: "重定向目标不合法或指向受限地址",
                resolved_command: trimmed,
              } satisfies TestResponse);
            }
            continue;
          }
          try { await response.body?.cancel(); } catch { /* body already closed */ }
          if (response.status < 200 || response.status >= 300) {
            return c.json({
              success: false,
              error: `连接失败: HTTP ${response.status}`,
              resolved_command: trimmed,
            } satisfies TestResponse);
          }
          return c.json({ success: true, error: null, resolved_command: trimmed } satisfies TestResponse);
        }
        return c.json({
          success: false,
          error: "重定向次数过多",
          resolved_command: trimmed,
        } satisfies TestResponse);
      } catch (err) {
        return c.json({
          success: false,
          error: `连接失败: ${String(err).slice(0, 200)}`,
          resolved_command: trimmed,
        } satisfies TestResponse);
      }
    }

    // stdio
    const resolved = resolveCommand(command);
    if (!resolved.ok) return c.json({ detail: resolved.error }, 400);
    const safeArgs = validateArgs(args);
    if (!safeArgs.ok) return c.json({ detail: safeArgs.error }, 400);

    const argv = spawnArgv(resolved.name, safeArgs.cleaned);
    let proc: ReturnType<typeof Bun.spawn> | null = null;
    try {
      proc = Bun.spawn(argv, {
        env: buildEnv(env),
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
    } catch (err) {
      const msg = err instanceof Error && /not found|ENOENT/i.test(err.message)
        ? `命令不存在: ${String(err)}`
        : `启动失败: ${String(err)}`;
      return c.json({
        success: false,
        error: msg,
        resolved_command: resolved.name,
        hint: windowsHint(resolved.name, msg),
      } satisfies TestResponse);
    }

    const stdout = proc.stdout;
    const stderr = proc.stderr;
    const reader = stdout && typeof stdout !== "number"
      ? createLineReader(stdout as ReadableStream<Uint8Array>)
      : null;
    const stderrPromise = stderr && typeof stderr !== "number"
      ? readStderr(stderr as ReadableStream<Uint8Array>)
      : Promise.resolve("");

    let stderrTail = "";
    const finish = async (response: TestResponse) => {
      try { proc?.kill(); } catch { /* noop */ }
      // kill 后让 stderr 读到最后一行；最多等 300ms，避免测试按钮被拖住。
      stderrTail = await Promise.race([stderrPromise, Bun.sleep(300).then(() => stderrTail)]);
      const tail = stderrTail.slice(-2_000);
      return c.json({
        ...response,
        ...(tail ? { stderr_tail: tail } : {}),
        ...(response.hint ? {} : { hint: windowsHint(resolved.name, tail) }),
      } satisfies TestResponse);
    };

    if (!reader) {
      return finish({ success: false, error: "无法读取 MCP 子进程 stdout", resolved_command: resolved.name });
    }
    const stdin = proc.stdin;
    if (!stdin || typeof stdin === "number") {
      return finish({ success: false, error: "MCP 子进程 stdin 不可写", resolved_command: resolved.name });
    }

    try {
      // 1) initialize
      const initId = 1;
      const initPayload = {
        jsonrpc: "2.0",
        id: initId,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "maxma-mcp-diagnostic", version: "1.0.0" },
        },
      };
      await stdin.write(`${JSON.stringify(initPayload)}\n`);
      await stdin.flush();

      let init: RpcMessage | null = null;
      const initDeadline = Date.now() + INIT_TIMEOUT_MS;
      while (Date.now() < initDeadline) {
        const msg = await reader.next(Math.max(1, initDeadline - Date.now()));
        if (String(msg.id) === String(initId)) { init = msg; break; }
      }
      if (!init) throw new Error("initialize 没有返回");
      if (init.error) throw new Error(`initialize 失败: ${init.error.message ?? JSON.stringify(init.error)}`);

      // 2) initialized 通知 + tools/list
      await stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      const listId = 2;
      await stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: listId, method: "tools/list", params: {} })}\n`);
      await stdin.flush();

      let list: RpcMessage | null = null;
      const listDeadline = Date.now() + LIST_TIMEOUT_MS;
      while (Date.now() < listDeadline) {
        const msg = await reader.next(Math.max(1, listDeadline - Date.now()));
        if (String(msg.id) === String(listId)) { list = msg; break; }
      }
      if (!list) throw new Error("tools/list 没有返回");
      if (list.error) throw new Error(`tools/list 失败: ${list.error.message ?? JSON.stringify(list.error)}`);

      const tools = Array.isArray(list.result?.tools) ? list.result.tools as unknown[] : [];
      const serverInfo = init.result?.serverInfo as { name?: unknown } | undefined;
      const protocolVersion = typeof init.result?.protocolVersion === "string" ? init.result.protocolVersion : undefined;
      return finish({
        success: true,
        error: null,
        resolved_command: resolved.name,
        tool_count: tools.length,
        ...(typeof serverInfo?.name === "string" ? { server_name: serverInfo.name } : {}),
        ...(protocolVersion ? { protocol_version: protocolVersion } : {}),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return finish({
        success: false,
        error: `MCP 握手失败: ${message}`,
        resolved_command: resolved.name,
      });
    }
  });

  return app;
}
