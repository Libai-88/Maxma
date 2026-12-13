/**
 * R6：pi 包扩展工具的活动集语义。
 *
 * 真实缺口：`createAgentSession({ tools })` 的 tools 是 allowlist。Maxma 以前
 * 总把默认工具清单传进去，包扩展工具能加载但进不了 registry；未传 tools 时
 * 又用默认活动集把它收回。这里用临时 agentDir 里的真实扩展锁住两条语义：
 *   - 未传 tools：扩展默认激活工具进入活动集；
 *   - 显式传 tools：保持严格 allowlist，扩展工具不越权激活。
 */

import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createMaxmaSessionWithExtensions } from "../src/kernel/pi-session";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r6-tools-"));
const agentDir = path.join(tempRoot, "agent");
const extensionsDir = path.join(agentDir, "extensions");
fs.mkdirSync(extensionsDir, { recursive: true });
fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ packages: [] }), "utf8");
fs.writeFileSync(
  path.join(extensionsDir, "probe.ts"),
  `import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const probe = defineTool({
  name: "r6_test_probe",
  label: "R6 Test Probe",
  description: "R6 package tool activation probe",
  parameters: Type.Object({}),
  async execute() {
    return { content: [{ type: "text", text: "r6-ok" }], details: {} };
  },
});

export default function (pi: ExtensionAPI) {
  pi.registerTool(probe);
}
`,
  "utf8",
);

async function create(options: { tools?: string[] } = {}) {
  return createMaxmaSessionWithExtensions({
    cwd: process.cwd(),
    agentDir,
    inMemory: true,
    ...options,
  });
}

afterAll(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe("R6 pi package tools", () => {
  test("extension default-active tool is activated when tools is omitted", async () => {
    const result = await create();
    try {
      expect(result.session.getActiveToolNames()).toContain("r6_test_probe");
    } finally {
      await result.session.dispose?.();
    }
  });

  test("explicit tools stays a strict allowlist", async () => {
    const result = await create({ tools: ["read"] });
    try {
      expect(result.session.getActiveToolNames()).toContain("read");
      expect(result.session.getActiveToolNames()).not.toContain("r6_test_probe");
    } finally {
      await result.session.dispose?.();
    }
  });
});
