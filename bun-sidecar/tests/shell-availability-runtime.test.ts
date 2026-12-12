/**
 * shell-availability 的运行时分支：bashProbe 缓存、工具替换、提示与 PATH 补齐。
 * 纯函数分支在 shell-availability.test.ts；这里补进程级状态与真实探测入口。
 */
import { afterEach, describe, expect, test } from "bun:test";

import {
  bashProbe,
  ensureBashOnPath,
  shellFallbackPrompt,
  shellStatus,
  substituteShellTool,
} from "../src/kernel/shell-availability";

const prevForce = process.env.MAXMA_SHELL_FORCE;
const prevForcePath = process.env.MAXMA_SHELL_FORCE_PATH;

afterEach(() => {
  if (prevForce === undefined) delete process.env.MAXMA_SHELL_FORCE;
  else process.env.MAXMA_SHELL_FORCE = prevForce;
  if (prevForcePath === undefined) delete process.env.MAXMA_SHELL_FORCE_PATH;
  else process.env.MAXMA_SHELL_FORCE_PATH = prevForcePath;
});

describe("shell-availability 运行时", () => {
  test("force none：工具表替换、提示、PATH 补齐都不做", () => {
    process.env.MAXMA_SHELL_FORCE = "none";
    expect(substituteShellTool(["read", "bash", "edit"])).toEqual(["read", "powershell", "edit"]);
    expect(shellFallbackPrompt()).toContain("powershell");
    expect(ensureBashOnPath().source).toBe("none");
    expect(shellStatus()).toMatchObject({ forced: "none", fallbackActive: true });
  });

  test("force bash：保留 bash、无提示、bashPath 来自覆盖值", () => {
    process.env.MAXMA_SHELL_FORCE = "bash";
    process.env.MAXMA_SHELL_FORCE_PATH = "C:\\fake\\bash.exe";
    expect(substituteShellTool(["read", "bash"])).toEqual(["read", "bash"]);
    expect(shellFallbackPrompt()).toBeUndefined();
    expect(ensureBashOnPath().bashPath).toBe("C:\\fake\\bash.exe");
    expect(shellStatus()).toMatchObject({ forced: "bash", fallbackActive: false });
  });

  test("真实探测结果在进程内缓存（同对象）", () => {
    delete process.env.MAXMA_SHELL_FORCE;
    delete process.env.MAXMA_SHELL_FORCE_PATH;
    expect(bashProbe()).toBe(bashProbe());
  });
});
