/**
 * shell-availability.ts — 本机有没有 bash，以及要不要退回 PowerShell。
 *
 * ## 为什么需要（2026-12 用户反馈）
 *
 * 不少 Windows 用户机器上既没有 WSL 也没有 Git Bash，`bash` 不在 PATH 里。
 * pi 的 bash 工具每次调用都会 spawn 失败，界面上表现为「命令执行失败」一次接一次
 * 地累加，而模型不知道为什么，只能反复重试——用户看到的就是「什么都干不了」。
 *
 * ## 现在的策略（按优先级）
 *
 * 1. PATH 里有 bash → 什么都不做。
 * 2. PATH 没有、但装了 Git for Windows（常见安装位置）→ 把它的 bin 目录追加进
 *    PATH，让 bash 工具照常工作。用户装了 Git 却没用上，是最憋屈的一种失败。
 * 3. 都没有 → 会话工具集里用 `powershell` 顶替 `bash`，并在系统提示里只加一句
 *    「本机没有 bash，用 powershell 工具」，避免模型反复撞同一个错。
 *
 * 不下载、不打包 bash：一个 shell 几十 MB，且版本/许可证都复杂；上面三步已经
 * 覆盖了绝大多数机器。
 */

import * as fs from "node:fs";
import * as path from "node:path";

export type BashSource = "path" | "git-for-windows" | "none";

export interface BashProbe {
  /** 可用的 bash 可执行文件；没有则为 undefined。 */
  bashPath?: string;
  source: BashSource;
  /** 探测过程中检查过的候选路径（诊断用，不包含 PATH 里的全部条目）。 */
  probed: string[];
}

const WELL_KNOWN_WINDOWS_BASH = [
  "C:\\Program Files\\Git\\bin\\bash.exe",
  "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
  "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
  "C:\\Program Files (x86)\\Git\\usr\\bin\\bash.exe",
];

/** 纯函数版（可测）：给定查找器与存在性判断，得出结论。 */
export function resolveBash(options: {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  which: (name: string) => string | null;
  exists: (file: string) => boolean;
}): BashProbe {
  const { platform, env, which, exists } = options;
  const onPath = which("bash");
  if (onPath) return { bashPath: onPath, source: "path", probed: [] };

  if (platform !== "win32") return { source: "none", probed: [] };

  const localAppData = env.LOCALAPPDATA ?? "";
  // 这些是 Windows 路径，必须用 win32 语义拼接：在 Linux 上 `path.join` 会生成
  // `C:\Users\...\Local/Programs/Git/bin/bash.exe` 这种混合分隔符，CI 上必挂。
  const candidates = [
    ...WELL_KNOWN_WINDOWS_BASH,
    ...(localAppData
      ? [
          path.win32.join(localAppData, "Programs", "Git", "bin", "bash.exe"),
          path.win32.join(localAppData, "Programs", "Git", "usr", "bin", "bash.exe"),
        ]
      : []),
  ];
  for (const candidate of candidates) {
    if (exists(candidate)) return { bashPath: candidate, source: "git-for-windows", probed: candidates };
  }
  return { source: "none", probed: candidates };
}

/**
 * 诊断开关 `MAXMA_SHELL_FORCE`：
 *   - `none`：**假装**本机没有 bash，用来在任何机器上复现「无 bash 降级」这条路；
 *   - `bash`：假装有 bash（排查"明明装了却没用上"）；
 *   - 其它/未设：按真实探测。
 * 只影响本进程的判定，不改系统环境；便携包里在启动器前 `set MAXMA_SHELL_FORCE=none`
 * 再双击即可复现。
 */
export type ShellForce = "none" | "bash" | undefined;

export function shellForce(): ShellForce {
  const raw = (process.env.MAXMA_SHELL_FORCE ?? "").trim().toLowerCase();
  if (raw === "none") return "none";
  if (raw === "bash") return "bash";
  return undefined;
}

/** 进程内只探测一次：PATH 在会话生命周期里不会变。 */
let cached: BashProbe | null = null;

export function bashProbe(): BashProbe {
  const force = shellForce();
  if (force === "none") return { source: "none", probed: ["forced:none"] };
  if (force === "bash") return { bashPath: process.env.MAXMA_SHELL_FORCE_PATH ?? "bash", source: "path", probed: ["forced:bash"] };
  if (cached) return cached;
  const which = (name: string): string | null => {
    try {
      return Bun.which(name);
    } catch {
      return null;
    }
  };
  const probe = resolveBash({
    platform: process.platform,
    env: process.env,
    which,
    exists: (file) => {
      try {
        return fs.existsSync(file);
      } catch {
        return false;
      }
    },
  });
  cached = probe;
  return probe;
}

/**
 * 确保障碍最小的那一步：找到 bash 就把它所在目录补进 PATH（不改其它环境变量），
 * 返回结论。幂等，可重复调用。
 */
export function ensureBashOnPath(): BashProbe {
  const probe = bashProbe();
  if (probe.bashPath && probe.source === "git-for-windows") {
    const dir = path.dirname(probe.bashPath);
    const current = process.env.PATH ?? "";
    const parts = current.split(path.delimiter).filter(Boolean);
    if (!parts.some((entry) => path.resolve(entry).toLowerCase() === path.resolve(dir).toLowerCase())) {
      process.env.PATH = [dir, ...parts].join(path.delimiter);
    }
  }
  return probe;
}

/**
 * 没有 bash 时，会话该用的工具名替换：把 bash 换成 powershell。
 * 只在 tools 列表里有 bash 时生效，保持其它工具顺序不变。
 */
export function substituteShellTool(tools: readonly string[]): string[] {
  const probe = bashProbe();
  if (probe.bashPath) return [...tools];
  return tools.map((tool) => (tool === "bash" ? "powershell" : tool));
}

/** 没有 bash 时追加给模型的唯一一句话（有 bash 时返回 undefined，零开销）。 */
export function shellFallbackPrompt(): string | undefined {
  const probe = bashProbe();
  if (probe.bashPath) return undefined;
  return "本机没有 bash。需要执行命令时使用 powershell 工具，命令按 PowerShell 语法书写；不要调用 bash 工具。";
}

/**
 * 无 bash 时的工具白名单规划（纯函数，可测）。
 *
 * pi 的 `tools` 是**精确名匹配**的白名单：只加 powershell、不删 bash，模型照样看得见
 * bash 并反复调用（每次失败都在历史里留一条 tool error）；而自己拼白名单时漏掉
 * customTools 的名字，记忆/办公/画布这些工具会被静默剔除。这条函数把两件事绑在一起。
 */
export function planFallbackTools(options: {
  baseTools: readonly string[];
  customToolNames: readonly string[];
  powershellAvailable: boolean;
}): string[] | undefined {
  const { baseTools, customToolNames, powershellAvailable } = options;
  if (!powershellAvailable) return undefined;
  const kept = baseTools.filter((name) => name !== "bash");
  const merged = [...kept, ...customToolNames.filter((name) => !kept.includes(name))];
  return merged.includes("powershell") ? merged : [...merged, "powershell"];
}

/** 诊断快照：给 /api/capabilities 与日志用，避免用户只能靠猜。 */
export function shellStatus(): {
  forced: ShellForce;
  bash: { ok: boolean; path?: string; source: BashSource };
  fallbackActive: boolean;
} {
  const probe = bashProbe();
  return {
    forced: shellForce(),
    bash: { ok: Boolean(probe.bashPath), ...(probe.bashPath ? { path: probe.bashPath } : {}), source: probe.source },
    fallbackActive: !probe.bashPath,
  };
}
