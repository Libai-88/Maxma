/**
 * tests/engine-info.test.ts — 引擎身份 / 版本比较 / agent 目录诊断（kernel/engine-info.ts）。
 *
 * 为什么补：`engine-info.ts` 挂在覆盖率 DEBT 名单（下限 34%），覆盖全靠
 * `engine-boundary.test.ts` / `pi-contract.test.ts` 间接带出来。间接覆盖对
 * 平台敏感：Windows 34.38%、ubuntu CI 30.91%，跌破下限。
 *
 * 注：`PI_PROVIDER_API_RENAMES` 当前是**空数组**（已安装 engine 的 API 名未改名），所以
 * `engineApiNames` / `resolveEngineApiName` 里的 rename 循环体永远不执行。
 * 这不是逻辑缺陷，是「为将来的改名预留的适配层」；覆盖率补不上那几行，
 * 但其余分支都能测。
 */

import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  agentDirDiagnostics,
  engineApiNames,
  engineIdentity,
  engineVersion,
  resolveEngineApiName,
  versionAtLeast,
} from "../src/kernel/engine-info";
import { PI_ENGINE_VERSION, PI_PROVIDER_APIS } from "../src/kernel/pi-contract";

describe("engineVersion / engineIdentity", () => {
  test("engineVersion 永不返回空串", () => {
    const v = engineVersion();
    expect(typeof v).toBe("string");
    expect(v.length).toBeGreaterThan(0);
  });

  test("产物里 pi 报 0.0.0 时回落到 Maxma 声明值", () => {
    // 便携包内 pi 读不到自己的 package.json，VERSION === "0.0.0"。
    // 这里断言的是契约：版本要么是 pi 的真实版本，要么是我们声明的版本，
    // 绝不能是 "0.0.0"。
    expect(engineVersion()).not.toBe("0.0.0");
  });

  test("engineIdentity 带上引擎包名与版本", () => {
    const id = engineIdentity();
    expect(id.name).toBe("@earendil-works/pi-coding-agent");
    expect(id.version).toBe(engineVersion());
  });

  test("声明版本与 pi-contract 的单源一致", () => {
    expect(PI_ENGINE_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe("versionAtLeast", () => {
  test("相等算达标", () => {
    expect(versionAtLeast("1.0.3", "1.0.3")).toBe(true);
  });

  test("逐段数值比较，不是字符串比较", () => {
    // 字符串比较 "1.10.0" < "1.9.0"，数值比较相反。这是最容易写错的点。
    expect(versionAtLeast("1.10.0", "1.9.0")).toBe(true);
    expect(versionAtLeast("1.9.0", "1.10.0")).toBe(false);
  });

  test("major / minor 优先于 patch", () => {
    expect(versionAtLeast("2.0.0", "1.99.99")).toBe(true);
    expect(versionAtLeast("1.10.0", "1.9.99")).toBe(true);
    expect(versionAtLeast("1.9.99", "1.10.0")).toBe(false);
  });

  test("段数不足按 0 补齐", () => {
    expect(versionAtLeast("1.2", "1.2.0")).toBe(true);
    expect(versionAtLeast("1", "1.0.0")).toBe(true);
    expect(versionAtLeast("1.2", "1.2.1")).toBe(false);
  });

  test("预发布后缀不影响数值段", () => {
    expect(versionAtLeast("1.0.3-beta.2", "1.0.3")).toBe(true);
  });

  test("非数字段按 0 处理，不抛错", () => {
    expect(() => versionAtLeast("abc", "1.0.0")).not.toThrow();
    expect(versionAtLeast("abc", "0.0.0")).toBe(true);
  });
});

describe("engineApiNames / resolveEngineApiName", () => {
  test("包含 pi 声明的基础 api 集合", () => {
    const names = engineApiNames();
    expect(Array.isArray(names)).toBe(true);
    for (const api of PI_PROVIDER_APIS) expect(names).toContain(api);
  });

  test("已知 api 名原样返回", () => {
    const known = engineApiNames()[0]!;
    expect(resolveEngineApiName(known)).toBe(known);
  });

  test("未知 api 名原样返回（不猜）", () => {
    expect(resolveEngineApiName("some-unknown-api")).toBe("some-unknown-api");
  });
});

describe("agentDirDiagnostics", () => {
  test("不传 expectedRoot 时 inside 为 null", () => {
    const diag = agentDirDiagnostics();
    expect(diag.expected_root).toBeNull();
    expect(diag.agent_dir_inside_expected).toBeNull();
    expect(typeof diag.agent_dir).toBe("string");
  });

  test("agent 目录落在期望根内时判 true", () => {
    const diag = agentDirDiagnostics(diagAgentDir());
    expect(diag.agent_dir_inside_expected).toBe(true);
    expect(diag.expected_root).not.toBeNull();
  });

  test("完全无关的根判 false（便携包注入失效的告警依据）", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-elsewhere-"));
    try {
      const diag = agentDirDiagnostics(outside);
      expect(diag.agent_dir_inside_expected).toBe(false);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test("expectedRoot 是 agent 目录的父级也算在内", () => {
    const agentDir = diagAgentDir();
    const parent = path.dirname(agentDir);
    const diag = agentDirDiagnostics(parent);
    expect(diag.agent_dir_inside_expected).toBe(true);
  });
});

/** 当前 getAgentDir() 解析到的目录（即 agentDirDiagnostics 自己会读到的那个）。 */
function diagAgentDir(): string {
  const diag = agentDirDiagnostics();
  return diag.agent_dir;
}
