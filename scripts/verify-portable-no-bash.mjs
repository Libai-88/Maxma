/**
 * P8：无 bash 机器的真实降级验证。
 *
 * 用已构建的便携包启动后端，显式 MAXMA_SHELL_FORCE=none（复刻没装 Git Bash /
 * WSL 的 Windows 用户），断言 /api/capabilities 的 shell 块：
 *   forced=none、bash.ok=false、fallbackActive=true
 * 并确认工具清单里不再暴露 bash、而是 powershell（Windows 上）。
 *
 * 用法：bun scripts/verify-portable-no-bash.mjs [便携包目录]
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { ensureBunRuntime, cleanupPortableData } from "./_portable-runtime.mjs";

const portableDir = path.resolve(process.argv[2] ?? path.resolve(import.meta.dir, "../dist/web-portable"));
const serverJs = path.join(portableDir, "server.js");
const bunExe = ensureBunRuntime(portableDir);
if (!bunExe || !fs.existsSync(bunExe) || !fs.existsSync(serverJs)) {
  console.error(`✗ 找不到便携包运行文件：${portableDir}`);
  process.exit(2);
}

const dataDir = path.join(portableDir, "data");
fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
const port = 8124;
const base = `http://127.0.0.1:${port}`;

const proc = Bun.spawn([bunExe, "run", serverJs], {
  cwd: portableDir,
  env: {
    ...process.env,
    MAXMA_DATA_DIR: dataDir,
    MAXMA_BUNDLE_DIR: portableDir,
    MAXMA_EXE_DIR: portableDir,
    PI_CODING_AGENT_DIR: path.join(dataDir, "pi"),
    MAXMA_BUN_PORT: String(port),
    MAXMA_API_PORT: String(port),
    MAXMA_BUN_HOST: "127.0.0.1",
    MAXMA_ENV: "production",
    MAXMA_SHELL_FORCE: "none",
  },
  stdout: "pipe",
  stderr: "pipe",
});

let childOut = "";
const drain = async (stream, tag) => {
  if (!stream) return;
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    childOut += `[${tag}] ${decoder.decode(chunk)}`;
    if (childOut.length > 8000) childOut = childOut.slice(-8000);
  }
};
void drain(proc.stdout, "out");
void drain(proc.stderr, "err");

const failures = [];
try {
  let ready = false;
  for (let i = 0; i < 120; i++) {
    await Bun.sleep(500);
    try {
      if ((await fetch(base + "/api/health")).ok) { ready = true; break; }
    } catch { /* 未就绪 */ }
  }
  if (!ready) {
    throw new Error(
      `后端未就绪（端口 ${port}）。子进程已退出=${proc.exitCode !== null}\n--- 子进程输出 ---\n${childOut || "(无输出)"}`,
    );
  }

  const token = (await (await fetch(base + "/api/auth/token")).json()).token;
  const cap = await (await fetch(base + "/api/capabilities", {
    headers: { "x-maxma-token": token },
  })).json();

  const shell = cap.shell ?? {};
  console.log("shell:", JSON.stringify(shell));
  if (shell.forced !== "none") failures.push(`shell.forced 期望 none，实得 ${shell.forced}`);
  if (shell.bash?.ok !== false) failures.push(`shell.bash.ok 期望 false，实得 ${shell.bash?.ok}`);
  if (shell.fallbackActive !== true) failures.push(`shell.fallbackActive 期望 true，实得 ${shell.fallbackActive}`);

  // W4：能力清单必须把 bash 从「可用」改成「降级/不可用」，不能只改 shell 块。
  const bashAvailability = cap.tool_availability?.bash;
  if (bashAvailability?.status !== "fallback" && bashAvailability?.status !== "unavailable") {
    failures.push(`tool_availability.bash.status 期望 fallback/unavailable，实得 ${bashAvailability?.status}`);
  }
  if (bashAvailability?.status === "fallback" && bashAvailability.fallback !== "powershell") {
    failures.push(`tool_availability.bash.fallback 期望 powershell，实得 ${bashAvailability?.fallback}`);
  }

  // 注意：capabilities.tools 是全局工具注册表，不是"本会话模型看到的工具白名单"。
  // bash→powershell 的替换发生在 create_session（bridge-pi planFallbackTools），
  // 由 bun-sidecar/tests/shell-availability.test.ts 锁住；这里不断言注册表。
} catch (err) {
  failures.push(String(err?.message ?? err));
} finally {
  try { proc.kill(); } catch { /* 已退出 */ }
  cleanupPortableData(dataDir);
}

if (failures.length) {
  console.error("\n❌ 无 bash 降级验证未通过：");
  for (const f of failures) console.error("   - " + f);
  process.exit(1);
}
console.log("\n✅ 无 bash 降级验证通过（forced=none / bash.ok=false / fallbackActive=true）");
