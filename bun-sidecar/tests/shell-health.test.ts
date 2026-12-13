/**
 * tests/shell-health.test.ts — 启动 shell 探测的**平台无关**覆盖。
 *
 * 为什么必须有这个文件：`shell-health.ts` 之前完全没有测试，它的覆盖率全靠
 * 别的测试顺带 import 出来的几个分支撑着。于是同一份代码在 Windows 开发机上
 * 行覆盖 69.57%（`probePowerShell` 真跑了一遍），在 ubuntu CI 上只剩 10.64%
 * （第 34 行 `process.platform !== "win32"` 直接早退，后面 16 行永远不执行），
 * 触发 `check-core-coverage.sh` 的 CORE ≥65% 门槛。
 *
 * 这里的策略：**不 mock 平台**，而是断言"两个平台都成立的不变量"。
 * 唯一真正平台相关的是 `probePowerShell` 的早退分支，用
 * `process.platform` 动态选期望值，两个平台各测各的分支。
 */

import { describe, expect, test } from "bun:test";

import { powershellFallbackNote, probeBash, probePowerShell, shellProbeInvocation } from "../src/kernel/shell-health";
import { SHELL_COMMAND_ENV_VAR } from "@earendil-works/pi-coding-agent";

const isWindows = process.platform === "win32";

describe("shellProbeInvocation", () => {
  test("env 传输：命令放 PI_BASH_COMMAND，不追加到 argv", () => {
    const invocation = shellProbeInvocation({
      shell: "C:\\Program Files\\Git\\bin\\bash.exe",
      args: ["-c", "eval -- \"$PI_BASH_COMMAND\""],
      commandTransport: "env",
    });
    expect(invocation.args).toEqual(["-c", "eval -- \"$PI_BASH_COMMAND\""]);
    expect(invocation.env[SHELL_COMMAND_ENV_VAR]).toBe("echo ok");
    expect(invocation.input).toBeUndefined();
  });

  test("stdin 传输：命令写入 stdin，不动 argv", () => {
    const invocation = shellProbeInvocation({ shell: "bash", args: ["-s"], commandTransport: "stdin" });
    expect(invocation.args).toEqual(["-s"]);
    expect(invocation.input).toBe("echo ok\n");
  });

  test("默认 argv 传输：命令追加到 args（powershell 兼容）", () => {
    const invocation = shellProbeInvocation({ shell: "pwsh", args: ["-NoProfile", "-Command"] });
    expect(invocation.args).toEqual(["-NoProfile", "-Command", "echo ok"]);
    expect(invocation.input).toBeUndefined();
  });
});

describe("probeBash", () => {
  test("返回完整的 ShellProbe 形状，不抛异常", () => {
    const probe = probeBash();
    expect(typeof probe.ok).toBe("boolean");
    expect(typeof probe.shell).toBe("string");
    expect(typeof probe.detail).toBe("string");
  });

  test("ok 为 false 时必须给出非空 detail（界面不撒谎）", () => {
    const probe = probeBash();
    if (!probe.ok) expect(probe.detail.length).toBeGreaterThan(0);
    else expect(probe.detail).toBe("");
  });

  test("缓存：60s 内重复调用返回同一对象", () => {
    const first = probeBash();
    const second = probeBash();
    expect(second).toBe(first);
  });

  test("force=true 绕过缓存，重新探测", () => {
    const cached = probeBash();
    const fresh = probeBash(true);
    // 内容可能相同（探测结果稳定），但必须是新对象而不是缓存那份
    expect(fresh).not.toBe(cached);
    expect(typeof fresh.ok).toBe("boolean");
  });
});

describe("probePowerShell", () => {
  test("非 Windows 平台直接判不可用，且不执行子进程", () => {
    const probe = probePowerShell();
    if (!isWindows) {
      expect(probe.ok).toBe(false);
      expect(probe.shell).toBe("");
      expect(probe.detail).toBe("not windows");
    } else {
      // Windows 上真跑一次，形状必须完整
      expect(typeof probe.ok).toBe("boolean");
      expect(typeof probe.shell).toBe("string");
    }
  });

  test("Windows 上缓存生效", () => {
    if (!isWindows) return;
    const first = probePowerShell();
    const second = probePowerShell();
    expect(second).toBe(first);
  });
});

describe("powershellFallbackNote", () => {
  test("注入文本包含 bash 失败原因与 powershell 指引", () => {
    const note = powershellFallbackNote({ ok: false, shell: "/bin/bash", detail: "NtCreateDirectoryObject 0xC0000022" });
    expect(note).toContain("bash 工具在当前机器上无法启动");
    expect(note).toContain("NtCreateDirectoryObject 0xC0000022");
    expect(note).toContain("powershell");
    expect(note).toContain("不要假装执行成功");
  });

  test("detail 截断到 200 字符，不把整段 stderr 灌进提示词", () => {
    const long = "x".repeat(500);
    const note = powershellFallbackNote({ ok: false, shell: "", detail: long });
    expect(note).toContain("x".repeat(200));
    expect(note).not.toContain("x".repeat(201));
  });
});
