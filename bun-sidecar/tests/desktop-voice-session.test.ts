import { afterEach, describe, expect, test } from "bun:test";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

import { handlePiCreateSession } from "../src/kernel/bridge/create-session";
import { DESKTOP_VOICE_SYSTEM_PROMPT } from "../src/kernel/persona-prompt";

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  delete process.env.MAXMA_DATA_DIR;
  delete process.env.PI_CODING_AGENT_DIR;
});

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}

function sseChunk(obj: Record<string, unknown>): string {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

describe("desktop-voice 语音专用会话模式", () => {
  test("固定双工具开局直挂、两轮工具列表字节不变、tool_search 0 次且真实 system prompt ≤900 字符", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-dv-test-"));
    const dataDir = path.join(tmp, "data");
    const agentDir = path.join(tmp, "agent");
    fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    process.env.MAXMA_DATA_DIR = dataDir;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const secret = "d".repeat(64);
    let desktopCalls = 0;
    const desktopServer = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => { body += String(d); });
      req.on("end", () => {
        if (req.headers["x-maxma-desktop-secret"] !== secret) { res.writeHead(401); res.end("{}"); return; }
        desktopCalls++;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          ok: true,
          data: { window: { hwnd: 777, title: "记事本", processName: "notepad.exe" }, controls: [{ id: 1, role: "Button", name: "保存", centerX: 10, centerY: 20 }], epoch: 1, truncated: false },
        }));
      });
    });
    const desktopPort = await listen(desktopServer);
    cleanups.push(() => new Promise<void>((r) => { desktopServer.closeAllConnections(); desktopServer.close(() => r()); }));

    fs.writeFileSync(path.join(dataDir, "api", "data", "desktop-agent.json"), JSON.stringify({ port: desktopPort, secret, pid: process.pid }));

    const toolLists: string[] = [];
    const systemPrompts: Array<{ length: number; content: string }> = [];
    const mockServer = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => { raw += String(d); });
      req.on("end", () => {
        if (!req.url?.endsWith("/chat/completions")) { res.writeHead(404); res.end(); return; }
        const body = JSON.parse(raw) as {
          tools?: Array<{ function?: { name?: string }; name?: string }>;
          messages?: Array<{ role?: string; content?: unknown }>;
        };
        const toolNames = (body.tools ?? []).map((t) => t.function?.name ?? t.name ?? "");
        toolLists.push(JSON.stringify(toolNames));
        const sys = body.messages?.[0];
        if (sys?.role === "system") systemPrompts.push({ length: String(sys.content || "").length, content: String(sys.content || "") });

        const msgs = body.messages ?? [];
        const hasToolResult = msgs[msgs.length - 1]?.role === "tool";
        const base = { id: "chatcmpl-mock", object: "chat.completion.chunk", created: 1700000000, model: "mock-voice" };
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        if (!hasToolResult) {
          res.write(sseChunk({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: null, tool_calls: [{ index: 0, id: `call_${toolLists.length}`, type: "function", function: { name: "desktop_observe", arguments: '{"mode":"controls"}' } }] }, finish_reason: null }] }));
          res.write(sseChunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 300, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 120 } } }));
        } else {
          res.write(sseChunk({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "已经帮你查看记事本界面。" }, finish_reason: null }] }));
          res.write(sseChunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 500, completion_tokens: 18, prompt_tokens_details: { cached_tokens: 250 } } }));
        }
        res.end("data: [DONE]\n\n");
      });
    });
    const mockPort = await listen(mockServer);
    cleanups.push(() => new Promise<void>((r) => { mockServer.closeAllConnections(); mockServer.close(() => r()); }));

    const sessions = new Map<string, never>();
    const sent: unknown[] = [];
    const io = { send: (_id: number | null, payload: unknown) => { sent.push(payload); }, sendError: (_id: number | null, msg: string) => { throw new Error(`create_session error: ${msg}`); }, sendEvent: () => {} };
    const sid = "a".repeat(32);
    await handlePiCreateSession({ io, sessions, pendingPlans: new Map() } as never, {
      session_id: sid,
      in_memory: true,
      cwd: tmp,
      runtime_mode: "desktop-voice",
      model: "mock-desktop-voice",
      provider: "mockvoice",
      base_url: `http://127.0.0.1:${mockPort}/v1`,
      api_key: "sk-mock-test",
      provider_type: "openai-completions",
      permission_mode: "auto",
      skills_enabled: false,
    }, 1);
    cleanups.push(() => { const rec = sessions.get(sid) as unknown as { session?: { dispose?: () => void } } | undefined; rec?.session?.dispose?.(); });

    const record = sessions.get(sid) as unknown as { session: { getActiveToolNames(): string[]; systemPrompt: string; prompt(t: string): Promise<unknown> } };
    const active = record.session.getActiveToolNames();
    expect([...active].sort()).toEqual(["desktop_act", "desktop_observe"]);
    expect(record.session.systemPrompt.length).toBeLessThanOrEqual(900);
    expect(record.session.systemPrompt).toContain("桌面语音助手");

    await record.session.prompt("帮我看看记事本");
    await record.session.prompt("再帮我看一下窗口");

    expect(desktopCalls).toBe(2); // 每轮直接执行 1 次 desktop_observe，没有 tool_search 往返
    expect(toolLists.length).toBe(4);
    for (const tl of toolLists) {
      const names = JSON.parse(tl) as string[];
      expect(names.sort()).toEqual(["desktop_act", "desktop_observe"]);
      expect(names).not.toContain("tool_search");
      expect(tl).toBe(toolLists[0]); // 两轮工具列表完全一致（前缀缓存友好）
    }
    expect(systemPrompts.length).toBeGreaterThanOrEqual(4);
    for (const sp of systemPrompts) {
      expect(sp.length).toBeLessThanOrEqual(900);
      expect(sp.content).not.toContain("<project_context>");
      expect(sp.content).not.toContain("<addendum>");
    }
    console.log(`[RT-01 evidence] session.systemPrompt=${record.session.systemPrompt.length} chars, apiSystemPrompt=${systemPrompts[0]!.length} chars, tools=${toolLists[0]}`);
    expect(DESKTOP_VOICE_SYSTEM_PROMPT.length).toBeLessThan(800);
  }, 60_000);
});
