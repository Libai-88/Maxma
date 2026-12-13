/**
 * 项目信任闸门回归：项目扩展是**可执行代码**，未信任时不能加载；
 * defaultProjectTrust:"never" 必须被尊重；显式 always / 项目信任记录才放行。
 */

import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createMaxmaSessionWithExtensions } from "../src/kernel/pi-session";
import { setProjectTrusted } from "../src/kernel/project-trust";

function makeProject(): { cwd: string; agentDir: string; marker: string } {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-trust-project-"));
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-trust-agent-"));
  const extDir = path.join(cwd, ".pi", "extensions");
  fs.mkdirSync(extDir, { recursive: true });
  const marker = path.join(cwd, "loaded.marker");
  fs.writeFileSync(
    path.join(extDir, "probe.js"),
    `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(marker)}, "loaded");\nexport default function () {}\n`,
    "utf8",
  );
  return { cwd, agentDir, marker };
}

function writeGlobalSettings(agentDir: string, settings: Record<string, unknown>): void {
  fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify(settings), "utf8");
}

function cleanup(project: { cwd: string; agentDir: string }): void {
  fs.rmSync(project.cwd, { recursive: true, force: true });
  fs.rmSync(project.agentDir, { recursive: true, force: true });
}

describe("kernel: project trust gate", () => {
  test("defaultProjectTrust=ask 且无信任记录：项目扩展不执行", async () => {
    const project = makeProject();
    try {
      const result = await createMaxmaSessionWithExtensions({
        inMemory: true,
        cwd: project.cwd,
        agentDir: project.agentDir,
        tools: [],
        mcpServers: [],
      });
      try {
        expect(result.projectTrust.trusted).toBe(false);
        expect(result.projectTrust.source).toBe("default:ask");
        expect(fs.existsSync(project.marker)).toBe(false);
        expect(result.extensions.extensions.some((ext) => ext.path.includes("probe.js"))).toBe(false);
      } finally {
        result.session.dispose();
      }
    } finally {
      cleanup(project);
    }
  });

  test("defaultProjectTrust=never：即使有项目记录也不执行", async () => {
    const project = makeProject();
    try {
      setProjectTrusted(project.agentDir, project.cwd, true);
      writeGlobalSettings(project.agentDir, { defaultProjectTrust: "never" });
      const result = await createMaxmaSessionWithExtensions({
        inMemory: true,
        cwd: project.cwd,
        agentDir: project.agentDir,
        tools: [],
        mcpServers: [],
      });
      try {
        expect(result.projectTrust.trusted).toBe(false);
        expect(result.projectTrust.source).toBe("default:never");
        expect(fs.existsSync(project.marker)).toBe(false);
      } finally {
        result.session.dispose();
      }
    } finally {
      cleanup(project);
    }
  });

  test("defaultProjectTrust=always：显式放行项目扩展", async () => {
    const project = makeProject();
    try {
      writeGlobalSettings(project.agentDir, { defaultProjectTrust: "always" });
      const result = await createMaxmaSessionWithExtensions({
        inMemory: true,
        cwd: project.cwd,
        agentDir: project.agentDir,
        tools: [],
        mcpServers: [],
      });
      try {
        expect(result.projectTrust.trusted).toBe(true);
        expect(result.projectTrust.source).toBe("default:always");
        expect(fs.readFileSync(project.marker, "utf8")).toBe("loaded");
        expect(result.extensions.extensions.some((ext) => ext.path.includes("probe.js"))).toBe(true);
      } finally {
        result.session.dispose();
      }
    } finally {
      cleanup(project);
    }
  });

  test("项目信任记录：ask 下只放行被记录的项目", async () => {
    const project = makeProject();
    const other = makeProject();
    try {
      setProjectTrusted(project.agentDir, project.cwd, true);
      const trusted = await createMaxmaSessionWithExtensions({
        inMemory: true,
        cwd: project.cwd,
        agentDir: project.agentDir,
        tools: [],
        mcpServers: [],
      });
      try {
        expect(trusted.projectTrust.source).toBe("project-store");
        expect(fs.existsSync(project.marker)).toBe(true);
      } finally {
        trusted.session.dispose();
      }

      const untrusted = await createMaxmaSessionWithExtensions({
        inMemory: true,
        cwd: other.cwd,
        agentDir: project.agentDir,
        tools: [],
        mcpServers: [],
      });
      try {
        expect(untrusted.projectTrust.trusted).toBe(false);
        expect(fs.existsSync(other.marker)).toBe(false);
      } finally {
        untrusted.session.dispose();
      }
    } finally {
      cleanup(project);
      cleanup(other);
    }
  });
});
