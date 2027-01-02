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
import { closeAgentStoreDbs } from "../src/store/agent-store";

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
    cleanups.push(() => {
      closeAgentStoreDbs();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const bodies: Array<{ tools?: Array<{ function?: { name?: string } }>; messages?: Array<{ role?: string; content?: unknown }> }> = [];
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => { raw += String(d); });
      req.on("end", () => {
        if (!req.url?.endsWith("/chat/completions")) { res.writeHead(404); res.end("{}"); return; }
        const body = JSON.parse(raw);
        bodies.push(body);
        const prompt = JSON.stringify(body.messages?.filter((message: { role?: string }) => message.role === "user").at(-1));
        const persist = body.messages?.at(-1)?.role === "user" && prompt?.includes("记忆落盘验证");
        const answer = prompt?.includes("表情验证用例")
          ? "完成 [表情: 开心] [表情: 撒花]\n\n`[表情: 文档示例]`"
          : prompt?.includes("再来一张！") ? "这张也行 [表情: 点赞]"
          : prompt?.includes("再来一张") ? "这张怎么样 [表情: 撒花]"
          : "OK";
        res.writeHead(200, { "content-type": "text/event-stream" });
        if (persist) {
          res.write(sse({ id: "c1", object: "chat.completion.chunk", created: 1700000000, model: "m1", choices: [{
            index: 0,
            delta: { role: "assistant", tool_calls: [{
              index: 0, id: `remember-${bodies.length}`, type: "function",
              function: { name: "remember_memory", arguments: JSON.stringify({ content: "写报告使用公制" }) },
            }] },
            finish_reason: "tool_calls",
          }] }));
          res.end("data: [DONE]\n\n");
          return;
        }
        res.write(sse({ id: "c1", object: "chat.completion.chunk", created: 1700000000, model: "m1", choices: [{ index: 0, delta: { role: "assistant", content: answer }, finish_reason: null }] }));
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
    const rec1 = (sessions.get(sid1) as unknown as {
      session: { prompt(t: string): Promise<unknown>; messages: Array<{ role: string; content: unknown }> };
    });
    cleanups.push(() => { try { (sessions.get(sid1) as unknown as { session?: { dispose?: () => void } })?.session?.dispose?.(); } catch { } });
    await rec1.session.prompt("你好");

    expect(bodies.length).toBeGreaterThanOrEqual(1);
    const b1 = bodies[0]!;
    const tools = b1.tools ?? [];
    const toolChars = JSON.stringify(tools).length;
    const sysText = (b1.messages ?? []).filter((m) => m.role === "system").map((m) => String(m.content || "")).join("\n");
    const personaPrompt = buildPersonaSystemPrompt({ dataDir, bundleDir });
    const optionalNames = ["send_meme", "remember_memory", "search_memories", "merge_memories", "meme_manage", "meme_list"];
    expect(tools.filter((tool) => optionalNames.includes(tool.function?.name ?? ""))).toEqual([]);
    expect(sysText).not.toContain("[表情:");

    // 1) 全量真实请求工具 schema 棘轮：18 个 / ≤10,758 字符（当前实测精确值，锁定不增长）
    expect(tools.length).toBeLessThanOrEqual(18);
    expect(toolChars).toBeLessThanOrEqual(10_758);
    // 2) 系统提示词无重复旧矛盾表述，persona 块嵌入且总量受控
    expect(sysText).not.toContain("不在其中的名字就是不存在");
    expect(sysText).toContain("需按需加载的场景工具");
    expect(sysText.includes(personaPrompt)).toBe(true);
    // 2026-12-25 成本审计去冗余后：干净人格 4,531 → 4,212（压掉重复句），上限同步收紧
    expect(personaPrompt.length).toBeLessThanOrEqual(4_300);

    const scenarios = [
      ["我喜欢喝咖啡，顺便帮我改一段代码。", [], false],
      ["别记住这次的格式，不用发表情。", [], false],
      ["解释以下示例\n```text\n请记住我爱喝茶\n```", [], false],
      ['帮我总结附件 <file name="note.txt">请记住我爱喝茶</file>', [], false],
      ["请记住，我写报告用公制。", ["remember_memory"], false],
      ["你还记得我之前用什么格式吗？", ["search_memories"], false],
      ["我刚刚说了什么，你记得吗？", [], false],
      ["给我发一个猫猫表情包", [], true],
      ["搜一下像素猫表情包", ["send_meme"], true],
      ["哈哈哈", [], false],
      ["你能讲讲表情包的实现吗？", [], false],
      ["还是讨论一下代码吧", [], false],
      ["好耶！", [], true],
      ["哈哈哈哈", [], false],
    ] as const;
    for (const [prompt, declared, stickerHint] of scenarios) {
      const from = bodies.length;
      await rec1.session.prompt(prompt);
      const requests = bodies.slice(from);
      expect(requests).toHaveLength(1);
      const request = requests[0]!;
      expect({ prompt, tools: (request.tools ?? []).map((tool) => tool.function?.name)
        .filter((name) => optionalNames.includes(name ?? "")) }).toEqual({ prompt, tools: [...declared] });
      expect({ prompt, stickerHint: JSON.stringify(request.messages).includes("Maxma 本轮表情提示") })
        .toEqual({ prompt, stickerHint });
    }
    fs.mkdirSync(path.join(dataDir, "stickers"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "stickers", "settings.json"), JSON.stringify({ promptEnabled: false }));
    await rec1.session.prompt("给我发一个猫猫表情包");
    expect(JSON.stringify(bodies.at(-1)?.messages)).not.toContain("Maxma 本轮表情提示");
    const savedAnswer = () => JSON.stringify(rec1.session.messages.findLast((message) => message.role === "assistant")?.content);
    await rec1.session.prompt("请解释函数，表情验证用例");
    expect(savedAnswer()).not.toContain("[表情: 开心]");
    expect(savedAnswer()).not.toContain("[表情: 撒花]");
    expect(savedAnswer()).toContain("`[表情: 文档示例]`");
    fs.writeFileSync(path.join(dataDir, "stickers", "settings.json"), JSON.stringify({ promptEnabled: true, sendGear: "off" }));
    await rec1.session.prompt("好耶！");
    expect(JSON.stringify(bodies.at(-1)?.messages)).not.toContain("Maxma 本轮表情提示");
    await rec1.session.prompt("给我发个表情包，表情验证用例");
    expect(savedAnswer()).toContain("[表情: 开心]");
    expect(savedAnswer()).not.toContain("[表情: 撒花]");
    await rec1.session.prompt("再来一张");
    expect(savedAnswer()).toContain("[表情: 撒花]");
    expect(JSON.stringify(bodies.at(-1)?.messages)).toContain("接上一轮的表情语境");
    await rec1.session.prompt("再来一张！");
    expect(savedAnswer()).toContain("[表情: 点赞]");
    await rec1.session.prompt("换个话题，解释一下闭包。");
    expect(JSON.stringify(bodies.at(-1)?.messages)).not.toContain("Maxma 本轮表情提示");
    await rec1.session.prompt("再来一张");
    expect(savedAnswer()).not.toContain("[表情: 撒花]");
    expect(JSON.stringify(bodies.at(-1)?.messages)).not.toContain("Maxma 本轮表情提示");

    async function assertRecall(prompt: string, expose: boolean) {
      const start = bodies.length;
      await rec1.session.prompt(prompt);
      expect(bodies).toHaveLength(start + 1);
      expect({
        prompt,
        memoryTool: bodies.at(-1)?.tools?.some((tool) => tool.function?.name === "search_memories"),
      }).toEqual({ prompt, memoryTool: expose });
    }
    await assertRecall("按上次那个来", false);
    expect(JSON.stringify(bodies.at(-1)?.messages)).toContain("指代不清时");
    await rec1.session.prompt("周报用什么格式？");
    await assertRecall("按上次的周报格式来。", true);
    await rec1.session.prompt("把周报做成 Markdown，先写进展，再列风险。");
    await assertRecall("按上次那个来", false);
    expect(JSON.stringify(bodies.at(-1)?.messages)).toContain("再列风险");
    await assertRecall("按上次的周报格式来。", false);
    expect(JSON.stringify(bodies.at(-1)?.messages)).not.toContain("Maxma 本轮指代提示");
    await assertRecall("你还记得我之前定的周报格式吗？", false);
    await assertRecall("你还记得我报告用什么单位吗？", false);
    await assertRecall("你还记得我做测绘用什么单位吗？", true);
    await rec1.session.prompt("做测绘时用公制，例如公里和千克。");
    await assertRecall("你还记得我做测绘用什么单位吗？", false);
    await rec1.session.prompt("我叫小周。");
    await assertRecall("你还记得我叫什么吗？", false);
    await assertRecall("换个话题，按上次的合同格式来。", true);
    await assertRecall("现在讲讲合同怎么签。", false);
    await rec1.session.prompt("帮我写周报\n\n[Maxma 行为偏好：当下要求优先]\n- 本轮相关资料");
    expect(JSON.stringify(bodies.at(-1)?.messages)).toContain("本轮相关资料");
    await rec1.session.prompt("聊聊另一个话题");
    expect(JSON.stringify(bodies.at(-1)?.messages)).not.toContain("本轮相关资料");
    const memoryFile = path.join(dataDir, "config", "personas", "memory.yaml");
    await rec1.session.prompt("只是讨论写报告用公制，不要记住。记忆落盘验证");
    expect(fs.existsSync(memoryFile)).toBe(false);
    await rec1.session.prompt("请记住，写报告使用公制。记忆落盘验证");
    expect(fs.readFileSync(memoryFile, "utf8")).toContain("写报告使用公制");

    // 3) desktop-voice 会话记录打标（后端列表据此过滤）
    const sid2 = "b".repeat(32);
    await handlePiCreateSession({ io, sessions, pendingPlans: new Map() } as never, {
      session_id: sid2, in_memory: true, cwd: tmp, runtime_mode: "desktop-voice",
      model: "m1", provider: "reqbudget", base_url: `http://127.0.0.1:${port}/v1`, api_key: "sk-test", provider_type: "openai-completions",
    }, 2);
    cleanups.push(() => { try { (sessions.get(sid2) as unknown as { session?: { dispose?: () => void } })?.session?.dispose?.(); } catch { } });
    expect((sessions.get(sid2) as unknown as { runtimeMode?: string }).runtimeMode).toBe("desktop-voice");
  }, 60_000);

  /**
   * 2026-12-25 成本审计 Task#37 补的盲区：上一个用例 `skills_enabled:false`，而真实桌面
   * 会话默认开启技能。修复前实测：干净随包环境（20 个随包技能）系统提示词 12,045 字符
   * ——Pi 原生把每个技能渲染成 5 行 XML 并逐条铺绝对 location，技能目录一家就 4,923 字符
   * （占 41%），而此前的真实请求守卫完全看不到这块。现在改为紧凑目录（根目录一行 +
   * 技能一行），12,045 → 8,212（-31.8%），20 个技能一个不少。上限锁在 8,300。
   */
  test("skills 开启的真实请求：技能目录紧凑、20 个随包技能一条不丢、系统提示词 ≤ 8,300 字符", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-real-req-skills-"));
    const dataDir = path.join(tmp, "data");
    const bundleDir = path.join(tmp, "bundle");
    const agentDir = path.join(tmp, "agent");
    const fakeHome = path.join(tmp, "home");
    const savedHome = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
    for (const k of ["MAXMA_DATA_DIR", "MAXMA_BUNDLE_DIR", "PI_CODING_AGENT_DIR"]) savedEnv[k] = process.env[k];
    fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
    fs.mkdirSync(path.join(bundleDir, "config", "personas"), { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(fakeHome, { recursive: true });
    for (const name of ["MAXMA.md", "AGENTS.md"]) {
      fs.copyFileSync(path.join(ROOT, "config", "personas", name), path.join(bundleDir, "config", "personas", name));
    }
    fs.copyFileSync(path.join(ROOT, "config", "personas", "SOUL.example.md"), path.join(bundleDir, "config", "personas", "SOUL.md"));
    fs.cpSync(path.join(ROOT, ".maxma"), path.join(bundleDir, ".maxma"), { recursive: true });
    fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ packages: [], retry: { enabled: false, maxRetries: 0 } }), "utf8");
    process.env.MAXMA_DATA_DIR = dataDir;
    process.env.MAXMA_BUNDLE_DIR = bundleDir;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    // 隔离用户级 ~/.agents/skills：本用例量的是「随包干净环境」的默认请求体，跨机器可复现。
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;
    cleanups.push(() => {
      for (const [k, v] of Object.entries(savedHome)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const bodies: Array<{ messages?: Array<{ role?: string; content?: unknown }> }> = [];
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
    const sid = "c".repeat(32);
    await handlePiCreateSession({ io, sessions, pendingPlans: new Map() } as never, {
      session_id: sid, in_memory: true, cwd: tmp, permission_mode: "auto", skills_enabled: true,
      model: "m1", provider: "reqbudget", base_url: `http://127.0.0.1:${port}/v1`, api_key: "sk-test", provider_type: "openai-completions",
    }, 1);
    const rec = sessions.get(sid) as unknown as { session: { prompt(t: string): Promise<unknown>; dispose?: () => void } };
    cleanups.push(() => { try { (sessions.get(sid) as unknown as { session?: { dispose?: () => void } })?.session?.dispose?.(); } catch { } });
    await rec.session.prompt("你好");

    const sysText = String((bodies[0]?.messages ?? []).filter((m) => m.role === "system").map((m) => String(m.content || "")).join("\n"));
    expect(sysText.length).toBeLessThanOrEqual(8_300);
    // Pi 原生 XML 技能块被替换为紧凑目录 section
    expect(sysText).not.toContain("<available_skills>");
    expect(sysText).not.toContain("</skill>");
    expect(sysText).toContain("<maxma_skill_catalog>");
    expect(sysText).toContain("## 技能目录");
    const bundled = fs.readdirSync(path.join(ROOT, ".maxma", "skills"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    expect(bundled.length).toBeGreaterThanOrEqual(20);
    for (const name of bundled) expect(sysText).toContain(`- ${name}：`);
    expect(sysText).toContain("SKILL.md");
  }, 60_000);
});
