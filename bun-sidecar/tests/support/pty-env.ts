/**
 * tests/support/pty-env.ts — 真机 PTY 用例的环境判定（Codex 对标 RT-07）。
 *
 * 为什么需要它：`exec_command` / `write_stdin` 的"真机"用例会在测试里调用
 * `scripts/build-pty-host.mjs` 编译 `pty-host.exe`，再启动 Win32 ConPTY 会话。
 * 这两步都**只能在 Windows 且带 .NET Framework csc.exe 的机器上**完成：
 *
 * - CI 的 sidecar job 跑在 ubuntu-latest，既无 csc.exe 也没有 ConPTY，
 *   用例会以"编译失败/宿主缺失"成片红——这不是产品缺陷，是环境不匹配。
 * - 部分受限会话（例如被父进程以管道/受限句柄启动的 agent shell）能编译却
 *   无法 `CreatePseudoConsole`（Win32 `ERROR_INVALID_HANDLE`），同样属于环境限制。
 *
 * 因此：**环境不具备时显式 skip 并打印原因**，绝不用"空断言"伪造通过；
 * 真机能力仍由 `verify-packaged-rt08.mjs`（在正式 ZIP 里实测 pty-host 协议）
 * 与真实桌面端覆盖。
 */

import * as fs from "node:fs";
import * as path from "node:path";

const WIN = process.env.SystemRoot || "C:\\Windows";

function cscAvailable(): boolean {
  const candidates = [
    path.join(WIN, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(WIN, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ];
  return candidates.some((p) => fs.existsSync(p));
}

/** 返回无法运行真机 PTY 用例的原因；环境可用时返回 null。 */
export function ptyHostEnvReason(): string | null {
  if (process.platform !== "win32") {
    return `非 Windows 平台（${process.platform}）：pty-host.exe 只能在本机 Windows 构建与运行`;
  }
  if (!cscAvailable()) {
    return "未找到 .NET Framework csc.exe：无法编译 pty-host.exe";
  }
  return null;
}

/** 运行期识别 ConPTY 句柄受限（受限会话/远程会话常见），用于显式跳过而非误红。 */
export function isConPtyUnavailable(text: string): boolean {
  return /CreatePseudoConsole failed/i.test(text);
}

/** 统一打印跳过原因，便于在 CI 日志里一眼看出是环境问题而非功能回归。 */
export function warnPtySkip(where: string, detail: string): void {
  console.warn(`[pty-skip] ${where}: ${detail}`);
}
