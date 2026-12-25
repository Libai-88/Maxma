/**
 * tests/real-request-budget.test.ts — 真实 HTTP 请求包体预算与提示词一致性守卫。
 *
 * 为什么需要它（盲测实测发现）：
 * 既有 `scripts/check-token-budget.mjs` 的探针只遍历 `buildPiCustomTools` 的自定义描述符，
 * 漏掉了每次真实请求都发送给模型的 Pi 内置工具与 `tool_search`（探针报 10 个/4939 字符时，
 * 真实请求实际是 18 个/10758 字符工具 schema）。本测试在本地 mock OpenAI HTTP 服务上直接
 * 截获真实出站请求体，锁住完整请求的工具 schema 总量、系统提示词无重复/矛盾工具清单，
 * 以及 `desktop-voice` 内部会话标记（供后端过滤）。
 */
import { afterEach, describe, expect, test } from "bun:test";
import http from "node:http";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";

import { handlePiCreateSession } from "../src/kernel/bridge/create-session";
import { buildPersonaSystemPrompt } from "../src/kernel/persona-prompt";

const ROOT = path.resolve(import.meta.dir, "../..");
const cleanups: Array<() => void | Promise<void>> = [];
const savedEnv: Record<string, string | undefined> = {};

afterEach(async () => {
  for (const k of ["MAXMA_DATA_DIR", "MAXMA_BUNDLE_DIR", "PI_CODING_AGENT_DIR"]) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
  while (cleanups.length) await cleanups.pop()!();
});

function sse(o: Record<string, unknown>): string {
  return `data: ${JSON.stringify(o)}\n\n`;
}

describe("真实出站模型请求预算（非仅自定义描述符探针）", () => {
  test("普通会话真实请求工具列表与系统提示词锁定基线、无矛盾工具清单，voice 会话带 internal 标记", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-real-req-budget-"));
    const dataDir = path.join(tmp, "data");
    const bundleDir = path.join(tmp, "bundle");
    const agentDir = path.join(tmp, "agent");
    for (const k of ["MAXMA_DATA_DIR", "MAXMA_BUNDLE_DIR", "PI_CODING_AGENT_DIR"]) savedEnv[k] = process.env[k];
    fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
    fs.mkdirSync(path.join(bundleDir, "config", "personas"), { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    for (const name of ["MAXMA.md", "AGENTS.md"]) {
      fs.copyFileSync(path.join(ROOT, "config", "personas", name), path.join(bundleDir, "config", "personas", name));
    }
    fs.copyFileSync(path.join(ROOT, "config", "personas", "SOUL.example.md"), path.join(bundleDir, "config", "personas", "SOUL.md"));
    fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ packages: [], retry: { enabled: false, maxRetries: 0 } }), "utf8");
    process.env.MAXMA_DATA_DIR = dataDir;
    process.env.MAXMA_BUNDLE_DIR = bundleDir;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const bodies: Array<{ tools?: Array<{ function?: { name?: string } }>; messages?: Array<{ role?: string; content?: unknown }> }> = [];
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => { raw += String(d); });
      req.on("end", () => {
        if (!req.url?.endsWith("/chat/completions")) { res.writeHead(404); res.end("{}"); return; }
        bodies.push(JSON.parse(raw));
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(sse({ id: "c1", object: "chat.completion.chunk", created: 1700000000, model: "m1", choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: null }] }));
        res.write(sse({ id: "c1", object: "chat.completion.chunk", created: 1700000000, model: "m1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 2 } }));
        res.end("data: [DONE]\n\n");
      });
    });
    const port = await new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as AddressInfo).port)));
    cleanups.push(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));

    const sessions = new Map<string, never>();
    const io = { send() {}, sendError(_id: number | null, m: string) { throw new Error(m); }, sendEvent() {} };

    const sid1 = "a".repeat(32);
    await handlePiCreateSession({ io, sessions, pendingPlans: new Map() } as never, {
      session_id: sid1, in_memory: true, cwd: tmp, permission_mode: "auto", skills_enabled: false,
      model: "m1", provider: "reqbudget", base_url: `http://127.0.0.1:${port}/v1`, api_key: "sk-test", provider_type: "openai-completions",
    }, 1);
    const rec1 = (sessions.get(sid1) as unknown as { session: { prompt(t: string): Promise<unknown> }; dispose?: () => void });
    cleanups.push(() => { try { (sessions.get(sid1) as unknown as { session?: { dispose?: () => void } })?.session?.dispose?.(); } catch { } });
    await rec1.session.prompt("你好");

    expect(bodies.length).toBeGreaterThanOrEqual(1);
    const b1 = bodies[0]!;
    const tools = b1.tools ?? [];
    const toolChars = JSON.stringify(tools).length;
    const sysText = (b1.messages ?? []).filter((m) => m.role === "system").map((m) => String(m.content || "")).join("\n");
    const personaPrompt = buildPersonaSystemPrompt({ dataDir, bundleDir });

    // 1) 全量真实请求工具 schema 棘轮：18 个 / ≤10,758 字符（当前实测精确值，锁定不增长）
    expect(tools.length).toBeLessThanOrEqual(18);
    expect(toolChars).toBeLessThanOrEqual(10_758);
    // 2) 系统提示词无重复旧矛盾表述，persona 块嵌入且总量受控
    expect(sysText).not.toContain("不在其中的名字就是不存在");
    expect(sysText).toContain("需按需加载的场景工具");
    expect(sysText.includes(personaPrompt)).toBe(true);
    expect(personaPrompt.length).toBeLessThanOrEqual(4_545);

    // 3) desktop-voice 会话记录打标（后端列表据此过滤）
    const sid2 = "b".repeat(32);
    await handlePiCreateSession({ io, sessions, pendingPlans: new Map() } as never, {
      session_id: sid2, in_memory: true, cwd: tmp, runtime_mode: "desktop-voice",
      model: "m1", provider: "reqbudget", base_url: `http://127.0.0.1:${port}/v1`, api_key: "sk-test", provider_type: "openai-completions",
    }, 2);
    cleanups.push(() => { try { (sessions.get(sid2) as unknown as { session?: { dispose?: () => void } })?.session?.dispose?.(); } catch { } });
    expect((sessions.get(sid2) as unknown as { runtimeMode?: string }).runtimeMode).toBe("desktop-voice");
  }, 60_000);
});
