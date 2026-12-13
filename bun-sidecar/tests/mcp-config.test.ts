/**
 * tests/mcp-config.test.ts — pi 原生 mcp.json 与 Maxma YAML 的合并视图。
 *
 * 守 W2 的核心语义：原生 `mcp.json` 不再被 `loadConfig` 整体替换；项目
 * `.pi/mcp.json` 只在信任后读取，且“只带 enabled/exposure/toolExposure”的
 * 同名条目是覆盖而不是替换。
 */

import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { loadMergedMcpConfig } from "../src/kernel/mcp";

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

describe("MCP native config merge", () => {
  test("全局 mcp.json 保留；项目覆盖只在信任后生效", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-mcp-cwd-"));
    const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-mcp-agent-"));
    try {
      writeJson(path.join(agentDir, "mcp.json"), {
        mcpServers: {
          native_demo: { command: "node", args: ["server.js"] },
          overridden: { url: "https://example.com/mcp", exposure: "deferred" },
        },
      });
      writeJson(path.join(cwd, ".pi", "mcp.json"), {
        mcpServers: {
          overridden: { enabled: false, exposure: "direct" },
        },
      });

      const trusted = loadMergedMcpConfig(cwd, agentDir, true);
      const native = trusted.servers.find((server) => server.name === "native_demo");
      expect(native).toBeDefined();
      expect(native!.source).toBe(path.join(agentDir, "mcp.json"));
      const overridden = trusted.servers.find((server) => server.name === "overridden");
      expect(overridden).toBeDefined();
      const config = overridden!.config as Record<string, unknown>;
      expect(config.url).toBe("https://example.com/mcp");
      expect(config.enabled).toBe(false);
      expect(config.exposure).toBe("direct");
      expect(overridden!.override).toBe(path.join(cwd, ".pi", "mcp.json"));

      const untrusted = loadMergedMcpConfig(cwd, agentDir, false);
      const untrustedOverride = untrusted.servers.find((server) => server.name === "overridden");
      expect((untrustedOverride!.config as Record<string, unknown>).enabled).toBeUndefined();
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
      fs.rmSync(agentDir, { recursive: true, force: true });
    }
  });

  test("损坏的 mcp.json 不阻断其他来源，只返回稳定错误", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-mcp-cwd-"));
    const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-mcp-agent-"));
    try {
      fs.writeFileSync(path.join(agentDir, "mcp.json"), "{ not json");
      const loaded = loadMergedMcpConfig(cwd, agentDir, false);
      expect(loaded.errors.some((error) => error.includes("invalid JSON"))).toBe(true);
      // 不因一个坏文件整体抛错；YAML 是否存在取决于运行环境，不能在这里断言。
      expect(Array.isArray(loaded.servers)).toBe(true);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
      fs.rmSync(agentDir, { recursive: true, force: true });
    }
  });

  test("YAML description/protocol 透传；tls_verify=false 给出明确诊断而不是假开关", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-mcp-cwd-"));
    const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-mcp-agent-"));
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-mcp-data-"));
    const previous = process.env.MAXMA_DATA_DIR;
    try {
      process.env.MAXMA_DATA_DIR = dataDir;
      const yamlFile = path.join(dataDir, "api", "data", "mcp_servers.yaml");
      fs.mkdirSync(path.dirname(yamlFile), { recursive: true });
      fs.writeFileSync(yamlFile, [
        "mcp_servers:",
        "  - server_id: demo_search",
        "    transport: streamable_http",
        "    url: https://example.com/mcp",
        "    description: 内部检索与知识库",
        "    protocol: 2026-07-28",
        "    tls_verify: false",
      ].join("\n"));

      const loaded = loadMergedMcpConfig(cwd, agentDir, false);
      const server = loaded.servers.find((entry) => entry.name === "demo_search");
      expect(server).toBeDefined();
      const config = server!.config as Record<string, unknown>;
      expect(config.description).toBe("内部检索与知识库");
      expect(config.protocol).toBe("2026-07-28");
      expect(config.tls_verify).toBeUndefined();
      expect(loaded.errors.some((error) => error.includes("TLS"))).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.MAXMA_DATA_DIR;
      else process.env.MAXMA_DATA_DIR = previous;
      fs.rmSync(cwd, { recursive: true, force: true });
      fs.rmSync(agentDir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
