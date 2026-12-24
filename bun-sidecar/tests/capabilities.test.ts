/**
 * tests/capabilities.test.ts — 生成的能力清单必须与代码事实源一致。
 *
 * 背景：`config/personas/MAXMA.md` 曾手写「没有调度器/定时任务，也没有内置浏览器」，
 * 而代码里两者都存在。模型据此主动告诉用户「没有这个功能」——提示词里的事实
 * 一旦与代码脱节，就变成用户能直接撞见的错误行为。
 *
 * 本文件守两件事：
 *   1. `capabilities.generated.ts` 与 `panes.ts` / `pi-contract.ts` 没有漂移
 *      （改了源却忘了重新生成 → 红）；
 *   2. 生成结果确实被拼进系统提示（接线没断）。
 *
 * 为什么重跑生成逻辑而不是只比对文件内容：只比文件的话，生成器本身写错了
 * 也会一起错到底。这里从源文本重新解析一遍，再与落盘结果对照。
 */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

import { execFileSync } from "node:child_process";
import {
  GENERATED_CONDITIONAL_TOOLS,
  GENERATED_CUSTOM_TOOLS,
  GENERATED_DEFERRED_TOOLS,
  GENERATED_ENABLED_TOOLS,
  GENERATED_EXTRA_TOOLS,
  GENERATED_PANES,
} from "../src/kernel/capabilities.generated";
import { CAPABILITY_PANES, DEFERRED_TOOL_NAMES } from "../src/kernel/capability-registry";
import { WORKBENCH_PANE_DATA } from "../../web/src/components/workbench/panes.generated";

const REPO = path.resolve(import.meta.dir, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), "utf8");

describe("生成的能力清单", () => {
  test("工作台面板元数据由统一注册表生成到 kernel 与 Web 两份产物", () => {
    const expected = CAPABILITY_PANES.map((p) => ({ id: p.id, label: p.label, group: p.group, summary: p.summary }));
    expect(GENERATED_PANES.map((p) => ({ id: p.id, label: p.label, group: p.group, summary: p.summary }))).toEqual(expected);
    expect(WORKBENCH_PANE_DATA.map((p) => ({ id: p.id, label: p.label, group: p.group, summary: p.summary }))).toEqual(expected);
    const panesTs = read("web/src/components/workbench/panes.ts");
    expect(panesTs).toContain("WORKBENCH_PANE_DATA.map");
    expect(panesTs).not.toMatch(/\{\s*id:\s*'browser',\s*label:/);
    expect(read("web/src/components/workbench/WorkbenchHost.tsx")).toContain("POPOUT_PANE_SET");
  });

  test("deferred 工具清单来自统一工具目录且生成文件无漂移", () => {
    expect([...GENERATED_DEFERRED_TOOLS]).toEqual([...DEFERRED_TOOL_NAMES]);
    execFileSync(process.execPath, [path.join(REPO, "scripts", "gen-capabilities.ts"), "--check"], { cwd: REPO, stdio: "pipe" });
  });

  /**
   * 这条就是本次事故的回归锁：浏览器面板存在，清单里就必须有它。
   * 如果哪天有人把 browser 面板删了，这里会跟着红——那正是需要重新审视
   * 「提示词里还能不能说有浏览器」的时刻。
   */
  test("浏览器面板在清单里（历史上曾被提示词错误否认）", () => {
    const browser = GENERATED_PANES.find((p) => p.id === "browser");
    expect(browser).toBeDefined();
    expect(browser!.label).toContain("浏览器");
  });

  test("工具清单与契约常量一致", () => {
    const contract = read("bun-sidecar/src/kernel/pi-contract.ts");
    const parse = (name: string): string[] => {
      const start = contract.indexOf(`export const ${name} = [`);
      if (start < 0) return [];
      const end = contract.indexOf("] as const", start);
      return [...contract.slice(start, end).matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    };

    expect([...GENERATED_ENABLED_TOOLS]).toEqual(parse("MAXMA_ENABLED_DEFAULT_TOOLS"));
    expect([...GENERATED_CUSTOM_TOOLS]).toEqual(parse("MAXMA_CUSTOM_TOOLS"));
    expect([...GENERATED_CONDITIONAL_TOOLS]).toEqual(parse("MAXMA_CONDITIONAL_TOOLS"));
    expect([...GENERATED_EXTRA_TOOLS]).toEqual(parse("MAXMA_ENGINE_TOOL_EXTRAS"));
  });

  test("生成文件与重新生成的结果一致（改了源要重跑 gen-capabilities）", () => {
    const onDisk = read("bun-sidecar/src/kernel/capabilities.generated.ts");
    // 生成器是纯函数式的文本转换，直接比对关键段落比复刻整个模板更稳：
    // 面板条目与工具数组必须逐个出现。
    for (const pane of GENERATED_PANES) {
      expect(onDisk).toContain(JSON.stringify(pane.id));
      expect(onDisk).toContain(JSON.stringify(pane.label));
    }
    for (const tool of [...GENERATED_ENABLED_TOOLS, ...GENERATED_CUSTOM_TOOLS]) {
      expect(onDisk).toContain(`"${tool}"`);
    }
  });
});

describe("能力清单进入系统提示", () => {
  test("注入文本包含生成的面板与工具，且不再有错误的能力否认", async () => {
    const { buildPersonaSystemPrompt } = await import("../src/kernel/persona-prompt");
    const prompt = buildPersonaSystemPrompt({
      dataDir: path.join(REPO, "api", "data"),
      bundleDir: REPO,
    });

    expect(prompt).toContain("本机实际能力");
    for (const pane of GENERATED_PANES) expect(prompt).toContain(pane.label);
    expect(prompt).toContain("browser_navigate");

    // 事故原文：这句曾让模型主动否认存在的能力。
    expect(prompt).not.toContain("没有调度器");
    expect(prompt).not.toContain("也没有内置浏览器");
  });
});
