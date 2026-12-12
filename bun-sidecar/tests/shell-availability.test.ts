/**
 * 无 bash 机器的降级判据：装了 Git for Windows 就补 PATH；真没有就换 powershell 工具。
 */
import { describe, expect, test } from "bun:test";
import { planFallbackTools, resolveBash } from "../src/kernel/shell-availability";

const existsIn = (set: string[]) => (file: string) => set.includes(file);

describe("resolveBash", () => {
  test("PATH 上有 bash 就不再看别的", () => {
    const probe = resolveBash({
      platform: "win32",
      env: {},
      which: () => "C:\\msys64\\usr\\bin\\bash.exe",
      exists: () => false,
    });
    expect(probe.source).toBe("path");
    expect(probe.bashPath).toContain("bash.exe");
  });

  test("PATH 没有但装了 Git for Windows：认出常见安装位置", () => {
    const probe = resolveBash({
      platform: "win32",
      env: {},
      which: () => null,
      exists: existsIn(["C:\\Program Files\\Git\\bin\\bash.exe"]),
    });
    expect(probe.source).toBe("git-for-windows");
    expect(probe.bashPath).toBe("C:\\Program Files\\Git\\bin\\bash.exe");
  });

  test("用户级安装的 Git 也能认出来", () => {
    const probe = resolveBash({
      platform: "win32",
      env: { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" },
      which: () => null,
      exists: existsIn(["C:\\Users\\u\\AppData\\Local\\Programs\\Git\\bin\\bash.exe"]),
    });
    expect(probe.bashPath).toBe("C:\\Users\\u\\AppData\\Local\\Programs\\Git\\bin\\bash.exe");
  });

  test("Windows 候选路径始终用反斜杠（不受宿主平台影响）", () => {
    // 宿主可能是 Linux/macOS；候选路径仍是 Windows 路径，不能混进 `/`。
    const probe = resolveBash({
      platform: "win32",
      env: { LOCALAPPDATA: "C:/Users/u/AppData/Local" },
      which: () => null,
      exists: () => false,
    });
    expect(probe.probed.length).toBeGreaterThan(0);
    for (const candidate of probe.probed) {
      expect(candidate.startsWith("C:\\")).toBe(true);
      expect(candidate.includes("/")).toBe(false);
    }
  });

  test("三种都没有：明确返回 none，并带回探测过的候选路径", () => {
    const probe = resolveBash({ platform: "win32", env: {}, which: () => null, exists: () => false });
    expect(probe.source).toBe("none");
    expect(probe.bashPath).toBeUndefined();
    expect(probe.probed.length).toBeGreaterThan(0);
  });

  test("非 Windows 平台不猜 Git 路径", () => {
    const probe = resolveBash({ platform: "linux", env: {}, which: () => null, exists: () => true });
    expect(probe.source).toBe("none");
  });
});

describe("planFallbackTools", () => {
  test("无 bash：剔除 bash、保留其它内置、带上自定义工具、追加 powershell", () => {
    const tools = planFallbackTools({
      baseTools: ["read", "bash", "edit", "write"],
      customToolNames: ["remember", "office", "genui"],
      powershellAvailable: true,
    });
    expect(tools).toEqual(["read", "edit", "write", "remember", "office", "genui", "powershell"]);
    expect(tools).not.toContain("bash");
  });

  test("powershell 也不可用时不动工具表（返回 undefined，交给上层报错）", () => {
    expect(
      planFallbackTools({ baseTools: ["read", "bash"], customToolNames: [], powershellAvailable: false }),
    ).toBeUndefined();
  });

  test("自定义工具里已有 powershell 时不重复追加", () => {
    const tools = planFallbackTools({
      baseTools: ["read", "bash"],
      customToolNames: ["powershell"],
      powershellAvailable: true,
    });
    expect(tools?.filter((name) => name === "powershell").length).toBe(1);
    expect(tools).not.toContain("bash");
  });
});

describe("MAXMA_SHELL_FORCE 诊断开关", () => {
  test("none：假装没有 bash，回退判定生效", async () => {
    process.env.MAXMA_SHELL_FORCE = "none";
    const mod = await import(`../src/kernel/shell-availability?force-none=${Date.now()}`);
    expect(mod.shellForce()).toBe("none");
    const status = mod.shellStatus();
    expect(status.bash.ok).toBe(false);
    expect(status.fallbackActive).toBe(true);
    delete process.env.MAXMA_SHELL_FORCE;
  });

  test("bash：假装有 bash，回退判定关闭", async () => {
    process.env.MAXMA_SHELL_FORCE = "bash";
    const mod = await import(`../src/kernel/shell-availability?force-bash=${Date.now()}`);
    expect(mod.shellStatus().fallbackActive).toBe(false);
    delete process.env.MAXMA_SHELL_FORCE;
  });
});

describe("无 bash 的工具替换与提示", () => {
  test("force none：bash 换成 powershell，提示模型改用 powershell", async () => {
    process.env.MAXMA_SHELL_FORCE = "none";
    const mod = await import(`../src/kernel/shell-availability?none-tools=${Date.now()}`);
    expect(mod.substituteShellTool(["read", "bash", "edit"])).toEqual(["read", "powershell", "edit"]);
    expect(mod.shellFallbackPrompt()).toContain("powershell");
    expect(mod.ensureBashOnPath().source).toBe("none");
    delete process.env.MAXMA_SHELL_FORCE;
  });

  test("force bash：工具表与提示都不动", async () => {
    process.env.MAXMA_SHELL_FORCE = "bash";
    process.env.MAXMA_SHELL_FORCE_PATH = "C:\\fake\\bash.exe";
    const mod = await import(`../src/kernel/shell-availability?bash-tools=${Date.now()}`);
    expect(mod.substituteShellTool(["read", "bash"])).toEqual(["read", "bash"]);
    expect(mod.shellFallbackPrompt()).toBeUndefined();
    expect(mod.ensureBashOnPath().bashPath).toBe("C:\\fake\\bash.exe");
    delete process.env.MAXMA_SHELL_FORCE;
    delete process.env.MAXMA_SHELL_FORCE_PATH;
  });

  test("真实探测结果在进程内缓存", async () => {
    delete process.env.MAXMA_SHELL_FORCE;
    const mod = await import(`../src/kernel/shell-availability?cache=${Date.now()}`);
    expect(mod.bashProbe()).toBe(mod.bashProbe());
  });
});
