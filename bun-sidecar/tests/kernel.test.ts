/**
 * tests/kernel.test.ts — kernel 骨架冒烟测试（阶段一 §6.2 任务 1 验收）。
 *
 * 只测 Maxma 粘合层，不测 pi 本体（官方包自带测试）；不发起模型调用。
 * 会话承载用官方 SessionManager.inMemory()（spike 已验证 Bun 1.3.14 兼容）。
 */

import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createMaxmaApprovalExtension, MAXMA_APPROVAL_EXTENSION_NAME } from "../src/kernel/extensions/maxma-approval";
import { approvalExtensionFor, createMaxmaSession } from "../src/kernel/pi-session";
import { applyMcpExposurePolicy } from "../src/kernel/mcp";
import { MAXMA_TOOL_SEARCH_TOOL } from "../src/kernel/pi-contract";
import { setProjectTrusted } from "../src/kernel/project-trust";
import { discoverMaxmaSkills } from "../src/kernel/skills";
import type { ApprovalGate, ApprovalRequest, ApprovalDecision } from "../src/kernel/types";
import { defineTool, type McpServerEntry } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/** 恒拒门（测试用，模拟超时默认拒绝的终态）。 */
function denyGate(): ApprovalGate {
  return {
    needsApproval(): boolean {
      return true;
    },
    async decide(_req: ApprovalRequest): Promise<ApprovalDecision> {
      return { approved: false, reason: "denied-by-test" };
    },
  };
}

describe("kernel: approvalExtensionFor", () => {
  test("auto 模式或未提供门时不装配审批扩展", () => {
    expect(approvalExtensionFor("auto", denyGate())).toBeUndefined();
    expect(approvalExtensionFor("ask", undefined)).toBeUndefined();
  });

  test("read_only/ask/operate 且有门时装配", () => {
    for (const mode of ["read_only", "ask", "operate"] as const) {
      const ext = approvalExtensionFor(mode, denyGate());
      expect(ext).toBeDefined();
      expect((ext as { name: string }).name).toBe(MAXMA_APPROVAL_EXTENSION_NAME);
    }
  });
});

describe("kernel: maxma-approval extension", () => {
  test("read_only 写入在扩展层直接 block，不调用 decide", async () => {
    let decideCalls = 0;
    const readOnlyGate: ApprovalGate = {
      decision: () => "deny",
      needsApproval: () => false,
      async decide(): Promise<ApprovalDecision> {
        decideCalls += 1;
        return { approved: true };
      },
    };
    const ext = createMaxmaApprovalExtension(readOnlyGate) as { factory: (pi: unknown) => void };
    let handler: ((event: unknown) => Promise<unknown>) | undefined;
    ext.factory({
      on: (_e: string, h: (e: unknown) => Promise<unknown>) => {
        handler = h;
        return () => {};
      },
      getAllTools: () => [{ name: "write", annotations: { readOnlyHint: false } }],
    });
    const result = await handler!({
      type: "tool_call",
      toolName: "write",
      toolCallId: "t3",
      input: { file_path: "a.txt" },
    }) as { block?: boolean; reason?: string };
    expect(result.block).toBe(true);
    expect(result.reason).toContain("只读");
    expect(result.reason).toContain("不要重试同一调用");
    expect(decideCalls).toBe(0);
  });

  test("gate 拒绝时返回官方 block 结果", async () => {
    const ext = createMaxmaApprovalExtension(denyGate()) as {
      factory: (pi: unknown) => void;
    };

    // 捕获注册的 tool_call handler（官方 ExtensionAPI.on 形状的最小 stub）
    let handler: ((event: unknown) => Promise<unknown>) | undefined;
    const fakePi = {
      on: (event: string, h: (e: unknown) => Promise<unknown>) => {
        if (event === "tool_call") handler = h;
        return () => {};
      },
      getAllTools: () => [{ name: "bash", annotations: { readOnlyHint: false } }],
    };
    ext.factory(fakePi);
    expect(handler).toBeDefined();

    const result = (await handler!({
      type: "tool_call",
      toolName: "bash",
      toolCallId: "t1",
      input: { command: "echo hi" },
    })) as { block?: boolean; reason?: string } | undefined;

    expect(result?.block).toBe(true);
    // 拒绝原因必须能约束模型：明确"不要重试同一调用"，而不是只回一句 was not approved
    expect(result?.reason).toContain("不要重试同一调用");
    expect(result?.reason).toContain("bash");
  });

  test("gate 放行时返回 undefined（官方放行约定）", async () => {
    const allowGate: ApprovalGate = {
      needsApproval: () => true,
      async decide(): Promise<ApprovalDecision> {
        return { approved: true };
      },
    };
    const ext = createMaxmaApprovalExtension(allowGate) as { factory: (pi: unknown) => void };
    let handler: ((event: unknown) => Promise<unknown>) | undefined;
    ext.factory({
      on: (_e: string, h: (e: unknown) => Promise<unknown>) => {
        handler = h;
        return () => {};
      },
      getAllTools: () => [],
    });
    const result = await handler!({ type: "tool_call", toolName: "read", toolCallId: "t2", input: {} });
    expect(result).toBeUndefined();
  });
});

describe("kernel: createMaxmaSession", () => {
  test("项目 Agent Skills 只在显式信任后进入会话", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-skills-"));
    const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-agent-"));
    const skillDir = path.join(cwd, ".agents", "skills", "verification-skill");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: verification-skill\ndescription: A skill used to verify discovery.\n---\nUse this skill for verification.\n",
    );

    try {
      // 发现接口可以先展示项目技能；它不建会话，不等于注入。
      const discovered = discoverMaxmaSkills(cwd);
      expect(discovered.skills.map((skill) => skill.name)).toContain("verification-skill");

      const untrusted = await createMaxmaSession({ inMemory: true, cwd, agentDir, mcpServers: [] });
      try {
        expect(untrusted.resourceLoader.getSkills().skills.map((skill) => skill.name))
          .not.toContain("verification-skill");
      } finally {
        untrusted.dispose();
      }

      setProjectTrusted(agentDir, cwd, true);
      const trusted = await createMaxmaSession({ inMemory: true, cwd, agentDir, mcpServers: [] });
      try {
        expect(trusted.resourceLoader.getSkills().skills.map((skill) => skill.name))
          .toContain("verification-skill");
        const expanded = (trusted as unknown as { _expandSkillCommand(text: string): string })
          ._expandSkillCommand("/skill:verification-skill");
        expect(expanded).toContain("Use this skill for verification.");
      } finally {
        trusted.dispose();
      }
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
      fs.rmSync(agentDir, { recursive: true, force: true });
    }
  });

  test("inMemory 会话创建 → 官方 API 面 → dispose", async () => {
    const session = await createMaxmaSession({ inMemory: true, cwd: import.meta.dir, mcpServers: [] });

    // 官方 AgentSession API 面（阶段一桥接依赖的最小集）
    expect(typeof session.prompt).toBe("function");
    expect(typeof session.steer).toBe("function");
    expect(typeof session.followUp).toBe("function");
    expect(typeof session.abort).toBe("function");
    expect(typeof session.waitForIdle).toBe("function");
    expect(typeof session.subscribe).toBe("function");
    expect(typeof session.getActiveToolNames).toBe("function");
    expect(typeof session.setActiveToolsByName).toBe("function");
    expect(session.isStreaming).toBe(false);

    // 默认内置工具：文件读写、检索与目录发现
    const tools = session.getActiveToolNames();
    for (const t of ["read", "bash", "edit", "write", "grep", "find", "ls"]) {
      expect(tools).toContain(t);
    }

    // 订阅返回退订函数（官方约定）
    const off = session.subscribe(() => {});
    expect(typeof off).toBe("function");
    off();

    session.dispose();
  });

  test("工具白名单生效（官方 CreateAgentSessionOptions.tools）", async () => {
    const session = await createMaxmaSession({ inMemory: true, cwd: import.meta.dir, tools: ["read"], mcpServers: [] });
    const tools = session.getActiveToolNames();
    expect(tools).toContain("read");
    expect(tools).not.toContain("bash");
    session.dispose();
  });

  test("默认活动集包含 tool_search，且不会被 getAllTools 全量覆盖", async () => {
    const session = await createMaxmaSession({ inMemory: true, cwd: import.meta.dir, mcpServers: [] });
    try {
      const active = session.getActiveToolNames();
      expect(active).toContain(MAXMA_TOOL_SEARCH_TOOL);
      expect(active).toContain("read");
      // 回归锁：旧实现 bindExtensions 后 setActiveToolsByName(getAllTools())，
      // 会把未启用的 powershell 也塞进活动集。
      expect(active).not.toContain("powershell");
    } finally {
      session.dispose();
    }
  });

  test("deferred 工具在 tool_search 命中后进入活动集", async () => {
    const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-tool-search-"));
    const deferred = defineTool({
      name: "deferred_echo",
      label: "Deferred Echo",
      description: "Echo text after being discovered by tool_search.",
      parameters: Type.Object({ text: Type.String() }),
      exposure: "deferred",
      async execute(_id, params) {
        return { content: [{ type: "text" as const, text: params.text }], details: undefined };
      },
    });
    const session = await createMaxmaSession({
      inMemory: true,
      cwd: import.meta.dir,
      agentDir,
      customTools: [deferred],
      mcpServers: [],
      // 默认装配路径：deferred 工具会注册进 registry，但不进入活动集；
      // tool_search 在默认工具清单里，负责按需发现它。
    });
    try {
      expect(session.getActiveToolNames()).not.toContain("deferred_echo");
      const search = session.getToolDefinition(MAXMA_TOOL_SEARCH_TOOL);
      expect(search).toBeDefined();
      const result = await search!.execute(
        "search-1",
        { query: "deferred_echo" },
        undefined,
        undefined,
        {} as never,
      );
      expect(result.content[0]?.type).toBe("text");
      expect(session.getActiveToolNames()).toContain("deferred_echo");
    } finally {
      session.dispose();
      fs.rmSync(agentDir, { recursive: true, force: true });
    }
  });

  test("显式 tools 白名单点名 deferred 自定义工具时仍注册可激活，未点名时不注册", async () => {
    const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-tool-allow-"));
    const deferred = defineTool({
      name: "deferred_echo",
      label: "Deferred Echo",
      description: "Echo text after being discovered by tool_search.",
      parameters: Type.Object({ text: Type.String() }),
      exposure: "deferred",
      async execute(_id, params) {
        return { content: [{ type: "text" as const, text: params.text }], details: undefined };
      },
    });
    try {
      const listed = await createMaxmaSession({
        inMemory: true,
        cwd: import.meta.dir,
        agentDir,
        tools: ["read", "deferred_echo"],
        customTools: [deferred],
        mcpServers: [],
      });
      try {
        expect(listed.getToolDefinition("deferred_echo")).toBeDefined();
        listed.setActiveToolsByName(["read", "deferred_echo"]);
        expect(listed.getActiveToolNames()).toContain("deferred_echo");
      } finally {
        listed.dispose();
      }
      const excluded = await createMaxmaSession({
        inMemory: true,
        cwd: import.meta.dir,
        agentDir,
        tools: ["read"],
        customTools: [deferred],
        mcpServers: [],
      });
      try {
        expect(excluded.getToolDefinition("deferred_echo")).toBeUndefined();
      } finally {
        excluded.dispose();
      }
    } finally {
      fs.rmSync(agentDir, { recursive: true, force: true });
    }
  });

  test("read_only 把 MCP codemode 暴露降级为 deferred，其他档位保持原样", () => {
    const entry = {
      name: "demo",
      config: {
        type: "http",
        url: "http://127.0.0.1:3000/mcp",
        exposure: "codemode",
        toolExposure: { read_doc: "codemode", list_docs: "direct" },
      },
      source: "test",
      scope: "extension",
    } as unknown as McpServerEntry;

    const [readOnly] = applyMcpExposurePolicy([entry], "read_only");
    expect((readOnly!.config as Record<string, unknown>).exposure).toBe("deferred");
    expect((readOnly!.config as Record<string, unknown>).toolExposure).toEqual({
      read_doc: "deferred",
      list_docs: "direct",
    });

    const [ask] = applyMcpExposurePolicy([entry], "ask");
    expect(ask).toBe(entry);
    expect((ask!.config as Record<string, unknown>).exposure).toBe("codemode");
  });
});
