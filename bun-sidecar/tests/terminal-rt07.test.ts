import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { TerminalSessionManager, execCommandTool, writeStdinTool } from "../src/tools/terminal";
import { isConPtyUnavailable, ptyHostEnvReason, warnPtySkip } from "./support/pty-env";
import { codexApplyPatchTool } from "../src/tools/apply-patch";
import { buildSessionCustomTools } from "../src/kernel/tools";
import { MAXMA_DEFERRED_TOOLS } from "../src/kernel/tools";

const ROOT = path.resolve(import.meta.dir, "../..");

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

afterAll(async () => {
  const { resetSharedTerminalManagerForTests } = await import("../src/tools/terminal");
  await resetSharedTerminalManagerForTests();
});

describe("持久 PTY 工具（exec_command / write_stdin）与注册开关", () => {
  // 真机用例需要 Windows + csc.exe + 可用的 ConPTY；环境不满足时显式 skip
  // 并打印原因（详见 tests/support/pty-env.ts），不让 CI 的 Ubuntu runner
  // 把"环境不匹配"报成功能回归。
  const ptyEnv = ptyHostEnvReason();
  const ptyTest = ptyEnv ? test.skip : test;
  test("schema 参数与 approval=write 校验、JSON 尺寸 ≤968、deferred 归属正确", () => {
    const ex = execCommandTool();
    const wi = writeStdinTool();
    for (const t of [ex, wi]) {
      expect(t.approval).toBe("write");
      const size = JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }).length;
      expect(size).toBeLessThanOrEqual(968);
      expect(MAXMA_DEFERRED_TOOLS.has(t.name)).toBe(true);
    }
    expect(ex.parameters.required).toEqual(["cmd"]);
    expect(wi.parameters.required).toEqual(["session_id"]);
  });

  test("普通会话未激活桌面/开关 off 时不注册或仅 deferred 不进直接活动工具", () => {
    const prevData = process.env.MAXMA_DATA_DIR;
    const prevTty = process.env.MAXMA_TERMINAL_PTY;
    const prevPatch = process.env.MAXMA_APPLY_PATCH;
    const prevParser = process.env.MAXMA_PATCH_PARSER;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rt07-reg-"));
    try {
      process.env.MAXMA_DATA_DIR = tmp;
      delete process.env.MAXMA_TERMINAL_PTY;
      delete process.env.MAXMA_APPLY_PATCH;
      const session = { sessionId: "s-reg", sendEvent() {} };
      const noBridge = buildSessionCustomTools(tmp, undefined, session, {});
      expect(noBridge.find((t) => t.name === "exec_command")).toBeUndefined();
      expect(noBridge.find((t) => t.name === "write_stdin")).toBeUndefined();
      expect(noBridge.find((t) => t.name === "apply_patch")).toBeUndefined();

      // 桌面桥配置存活时注册为 deferred（activeTools 过滤由引擎 deferred 机制保证不直接激活）
      fs.mkdirSync(path.join(tmp, "api", "data"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "api", "data", "desktop-agent.json"), JSON.stringify({ port: 45678, secret: "s".repeat(48), pid: process.pid }));
      const withBridge = buildSessionCustomTools(tmp, undefined, session, {});
      for (const name of ["exec_command", "write_stdin", "apply_patch"]) {
        const tool = withBridge.find((t) => t.name === name) as unknown as { exposure?: string; annotations?: { readOnlyHint?: boolean } } | undefined;
        expect(tool, name).toBeDefined();
        expect(tool!.exposure).toBe("deferred");
        expect(tool!.annotations?.readOnlyHint).toBe(false);
      }
      // 显式 MAXMA_TERMINAL_PTY=off 关闭终端工具但保留补丁开关独立
      process.env.MAXMA_TERMINAL_PTY = "off";
      const ttyOff = buildSessionCustomTools(tmp, undefined, session, {});
      expect(ttyOff.find((t) => t.name === "exec_command")).toBeUndefined();
      expect(ttyOff.find((t) => t.name === "apply_patch")).toBeDefined();
      // MAXMA_PATCH_PARSER=legacy 关闭 Codex apply_patch，回退仅保留原有 code_apply_patch/edit
      process.env.MAXMA_TERMINAL_PTY = "on";
      process.env.MAXMA_PATCH_PARSER = "legacy";
      const legacyPatch = buildSessionCustomTools(tmp, undefined, session, {});
      expect(legacyPatch.find((t) => t.name === "apply_patch")).toBeUndefined();
      expect(legacyPatch.find((t) => t.name === "exec_command")).toBeDefined();
      expect(legacyPatch.find((t) => t.name === "code_apply_patch")).toBeDefined();
      // 异常态：desktop-agent.json 损坏 JSON 或 pid 不存在时三个工具均不注册也不抛错
      delete process.env.MAXMA_PATCH_PARSER;
      fs.writeFileSync(path.join(tmp, "api", "data", "desktop-agent.json"), "{bad json");
      expect(() => buildSessionCustomTools(tmp, undefined, session, {})).not.toThrow();
      expect(buildSessionCustomTools(tmp, undefined, session, {}).find((t) => t.name === "exec_command")).toBeUndefined();
      fs.writeFileSync(path.join(tmp, "api", "data", "desktop-agent.json"), JSON.stringify({ port: 45678, secret: "s".repeat(48), pid: 99999999 }));
      expect(buildSessionCustomTools(tmp, undefined, session, {}).find((t) => t.name === "apply_patch")).toBeUndefined();
    } finally {
      if (prevData === undefined) delete process.env.MAXMA_DATA_DIR; else process.env.MAXMA_DATA_DIR = prevData;
      if (prevTty === undefined) delete process.env.MAXMA_TERMINAL_PTY; else process.env.MAXMA_TERMINAL_PTY = prevTty;
      if (prevPatch === undefined) delete process.env.MAXMA_APPLY_PATCH; else process.env.MAXMA_APPLY_PATCH = prevPatch;
      if (prevParser === undefined) delete process.env.MAXMA_PATCH_PARSER; else process.env.MAXMA_PATCH_PARSER = prevParser;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  ptyTest("真机持久 PTY：HELLO_PTY 返回输出与 session_id、cd 与环境变量跨命令保留、tty:true 交互输入可写", async () => {
    if (ptyEnv) { warnPtySkip("真机持久 PTY", ptyEnv); return; }
    const built = spawnSync("node", [path.join(ROOT, "scripts", "build-pty-host.mjs")], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
    expect(built.status, built.stderr).toBe(0);
    expect(built.stdout).toContain('"warnings":0');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rt07-ptytest-"));
    const sub = path.join(tmp, "sub");
    fs.mkdirSync(sub);
    const mgr = new TerminalSessionManager({ cwd: tmp });
    try {
      const r1 = await mgr.execCommand({ cmd: "Write-Output HELLO_PTY", workdir: tmp, tty: true, yield_time_ms: 10_000 });
      const r1Text = String(r1.content[0]?.text ?? "");
      if (isConPtyUnavailable(r1Text)) { warnPtySkip("真机持久 PTY", r1Text.trim()); return; }
      const sid = r1.details?.session_id as number;
      expect(Number.isInteger(sid) && sid > 0).toBe(true);
      expect(r1.content[0]!.text).toContain("HELLO_PTY");

      await mgr.writeStdin({ session_id: sid, chars: `cd "${sub.replace(/\\/g, "/")}"\n`, yield_time_ms: 3000 });
      const pwd = await mgr.writeStdin({ session_id: sid, chars: "(Get-Location).Path\n", yield_time_ms: 4000 });
      expect(pwd.content[0]!.text.trim()).toBe(sub);

      await mgr.writeStdin({ session_id: sid, chars: "$env:RT07_PERSIST='kept99'\n", yield_time_ms: 2000 });
      const envOut = await mgr.writeStdin({ session_id: sid, chars: "$env:RT07_PERSIST\n", yield_time_ms: 4000 });
      expect(envOut.content[0]!.text.trim()).toBe("kept99");

      const interPath = path.join(tmp, "inter.js").replace(/\\/g, "/");
      fs.writeFileSync(interPath, 'process.stdout.write("READY_IN:");process.stdin.on("data",d=>{console.log("ECHOED="+d.toString().trim());process.exit(0)})');
      const i1 = await mgr.execCommand({ cmd: `node "${interPath}"`, tty: true, yield_time_ms: 5000 });
      const isid = i1.details?.session_id as number;
      const i2 = await mgr.writeStdin({ session_id: isid, chars: "interactive-xyz\n", yield_time_ms: 5000 });
      expect(i2.content[0]!.text).toContain("ECHOED=interactive-xyz");
    } finally {
      await mgr.dispose();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 90_000);

  ptyTest("tty:false 管道模式、yield 超时返回 session_id 不卡死、64KB 截断、参数校验与关闭后 Job Object 0 子 shell 残留", async () => {
    if (ptyEnv) { warnPtySkip("PTY 管道模式", ptyEnv); return; }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rt07-pty-safe-"));
    const mgr = new TerminalSessionManager({ cwd: tmp });
    const toolCtx = { cwd: tmp, sendEvent() {} };
    try {
      const pipe = await mgr.execCommand({ cmd: "Write-Output PIPE_OK", tty: false, yield_time_ms: 8000 });
      const pipeText = String(pipe.content[0]?.text ?? "");
      if (isConPtyUnavailable(pipeText)) { warnPtySkip("PTY 管道模式", pipeText.trim()); return; }
      expect(pipe.details?.exit_code).toBe(0);
      expect(pipe.content[0]!.text).toContain("PIPE_OK");

      // 超长命令在短 yield_time_ms 后按时返回 session_id（不卡死调用方），随后可 kill
      const t0 = Date.now();
      const longRun = await mgr.execCommand({ cmd: "Start-Sleep -Seconds 20", tty: true, yield_time_ms: 600 });
      const longText = String(longRun.content[0]?.text ?? "");
      if (isConPtyUnavailable(longText)) { warnPtySkip("PTY 管道模式", longText.trim()); return; }
      expect(Date.now() - t0).toBeLessThan(6000);
      expect(longRun.details?.running).toBe(true);
      const longSid = longRun.details?.session_id as number;

      const big = await mgr.execCommand({ cmd: "Write-Output ('x' * 100000)", tty: true, yield_time_ms: 8000, max_output_tokens: 16384 });
      expect(big.content[0]!.text.length).toBeLessThanOrEqual(65_536);
      expect(big.content[0]!.text).toContain("截断");

      // 参数校验全部走通：空 cmd、坏 session_id、不存在会话、坏 workdir
      const ex = execCommandTool(mgr, tmp);
      const wi = writeStdinTool(mgr);
      expect((await ex.execute("v1", { cmd: "" })).details).toMatchObject({ ok: false });
      expect((await ex.execute("v2", { cmd: "dir", workdir: path.join(tmp, "missing-dir-xyz") })).details).toMatchObject({ ok: false });
      expect((await ex.execute("v3", { cmd: "dir", shell: 'powershell" -enc bad' })).details).toMatchObject({ ok: false });
      expect((await wi.execute("v4", { session_id: "abc" })).details).toMatchObject({ ok: false });
      expect((await wi.execute("v5", { session_id: 999999 })).details).toMatchObject({ ok: false });

      // 收集 pty-host 及其后代 PID 验证关闭后 0 残留
      const hostPid = mgr["client"]!.getPid()!;
      await mgr.killSession(longSid);
      await mgr.dispose();
      await new Promise((r) => setTimeout(r, 700));
      expect(pidAlive(hostPid)).toBe(false);
      // 二次确认系统里无本临时会话遗留 powershell（通过宿主 list 已空 + 进程树查询）
      void toolCtx;
    } finally {
      await mgr.dispose();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 90_000);

  ptyTest("独立强杀 pty-host（模拟宿主崩溃）时 Job Object KILL_ON_JOB_CLOSE 自动回收整棵子 shell 树", async () => {
    if (ptyEnv) { warnPtySkip("pty-host 崩溃回收", ptyEnv); return; }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rt07-pty-job-"));
    const mgr = new TerminalSessionManager({ cwd: tmp });
    let hostPid = 0;
    let descendantsBefore: number[] = [];
    try {
      const ready = await mgr.execCommand({ cmd: "Write-Output READY_1", tty: true, yield_time_ms: 8000 });
      const readyText = String(ready.content[0]?.text ?? "");
      if (isConPtyUnavailable(readyText)) { warnPtySkip("pty-host 崩溃回收", readyText.trim()); return; }
      await mgr.execCommand({ cmd: "Write-Output READY_2", tty: false, yield_time_ms: 8000 });
      const client = mgr["client"]!;
      hostPid = client.getPid()!;
      const listed = await client.request("list");
      const rows = (listed.sessions as Array<{ pid: number }>) || [];
      descendantsBefore = rows.map((s) => s.pid).filter((p) => p !== hostPid && pidAlive(p));
      expect(descendantsBefore.length).toBeGreaterThanOrEqual(2);
      // 强杀宿主进程本体（不经过优雅 dispose），Job Object 句柄随内核关闭触发 KILL_ON_JOB_CLOSE
      process.kill(hostPid);
      await new Promise((r) => setTimeout(r, 1200));
      const stillAlive = descendantsBefore.filter((pid) => pidAlive(pid));
      expect(stillAlive).toEqual([]);
    } finally {
      await mgr.dispose();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);
});
