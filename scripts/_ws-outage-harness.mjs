/**
 * scripts/_ws-outage-harness.mjs — 断线/流式中断验收装置（本地，不联网）。
 *
 * 起两个服务：
 *   8280  假模型（OpenAI /chat/completions SSE，默认 500ms/字）——注册成 provider
 *         后走真实 provider → pi → WS → 前端链路，可精确在流式中途掐断。
 *   8272  WS 代理 → 127.0.0.1:8271（真实后端）。HTTP 全透传，WS 可一键拒绝/踢断，
 *         用来复现「后端活着、只有 WS 不通」这种形态。
 *
 * 控制面：POST/GET /__ctl?set=allow|block&close=1
 *   allow  正常
 *   block  拒绝新的 WS 升级（HTTP 仍 200）
 *   close=1 立刻踢掉现有上游 WS（模拟链路中断）
 *
 * 用法：
 *   1) 起后端（另开）：MAXMA_DATA_DIR=... MAXMA_BUN_PORT=8271 bun run dist/bun-server/server.js
 *   2) bun run scripts/_ws-outage-harness.mjs
 *   3) 注册 provider：POST /api/providers {id:"stub-local", provider_type:"openai",
 *      base_url:"http://127.0.0.1:8280/v1", models:["stub-stream"]}
 *   4) 浏览器打开 http://127.0.0.1:8272/（HTTP 与 WS 都走代理），
 *      localStorage 设 maxma_selected_provider=stub-local / maxma_selected_model=stub-stream
 *
 * 这个文件不是产品代码：前缀 `_` 与其他验收脚本一致，不参与打包。
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const UP = "http://127.0.0.1:8271";
const DIR = process.env.MAXMA_WS_HARNESS_DIR ?? "D:/Temp/ws-test";
const FLAG = `${DIR}/flag`;
mkdirSync(DIR, { recursive: true });
if (!(() => { try { return readFileSync(FLAG, "utf8"); } catch { return null; } })()) {
  writeFileSync(FLAG, "allow");
}

function flag() {
  try { return readFileSync(FLAG, "utf8").trim(); } catch { return "allow"; }
}

// ── 假模型 ────────────────────────────────────────────────
const STUB_PORT = Number(process.env.MAXMA_WS_STUB_PORT ?? 8280);
const CHUNK_MS = Number(process.env.MAXMA_WS_STUB_CHUNK_MS ?? 500);
let stubHits = 0;

Bun.serve({
  port: STUB_PORT,
  idleTimeout: 255,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/models")) {
      return Response.json({ object: "list", data: [{ id: "stub-stream", object: "model" }] });
    }
    if (!url.pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
    stubHits += 1;
    const hitId = stubHits;
    // 画布工具流程：第一次请求 → 回一个 canvas_apply 的 tool_call；
    // 带 tool 结果的第二次请求 → 回一句文本收尾。
    let body = {};
    try { body = await req.clone().json(); } catch { /* 非 JSON 就按普通流处理 */ }
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    const lastUser = [...messages].reverse().find((m) => m?.role === "user");
    const lastUserText = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "");
    // 只看"最后一条 user 之后"有没有 tool 结果：历史里的旧 tool 不能影响本轮判断。
    const lastUserIndex = messages.map((m) => m?.role).lastIndexOf("user");
    const hasToolResult = messages.slice(lastUserIndex + 1).some((m) => m?.role === "tool");
    const hasCanvasTool = Array.isArray(body?.tools) && body.tools.some((t) => t?.function?.name === "canvas_apply");
    const wantsCanvas = hasCanvasTool && /画布/.test(lastUserText) && !hasToolResult;

    if (wantsCanvas) {
      const args = JSON.stringify({ operations: [{ op: "add_text", text: `跨窗口${hitId}`, x: 60, y: 90, fontSize: 32 }] });
      const encoder0 = new TextEncoder();
      const stream0 = new ReadableStream({
        start(controller) {
          const send = (delta, finish = null) => controller.enqueue(encoder0.encode(`data: ${JSON.stringify({
            id: `stub-${hitId}`, object: "chat.completion.chunk", created: 1, model: "stub-stream",
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`));
          send({ role: "assistant", content: null, tool_calls: [{ index: 0, id: `call_canvas_${hitId}`, type: "function", function: { name: "canvas_apply", arguments: "" } }] });
          send({ tool_calls: [{ index: 0, function: { arguments: args } }] });
          send({}, "tool_calls");
          controller.enqueue(encoder0.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(stream0, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
    }

    const words = [..."这是本地假模型逐字输出的内容用于验证流式中断"];
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      // 订阅端主动中止（前端停止/后端 cancel 生效）时 Bun 会调 cancel()：
      // 用它区分"取消传到了 provider"和"取消只停了客户端"。
      cancel() { console.log(`[stub] aborted hit#${hitId}`); },
      async start(controller) {
        const emit = (delta, finish = null) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({
            id: "stub-1", object: "chat.completion.chunk", created: 1, model: "stub-stream",
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`));
        };
        emit({ role: "assistant", content: "" });
        for (const word of words) {
          emit({ content: word });
          await Bun.sleep(CHUNK_MS);
        }
        emit({}, "stop");
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  },
});
console.log(`stub model on ${STUB_PORT}, ${CHUNK_MS}ms/chunk`);

// ── WS 代理 ───────────────────────────────────────────────
const PROXY_PORT = Number(process.env.MAXMA_WS_PROXY_PORT ?? 8272);
const upstreams = new Set();

const server = Bun.serve({
  port: PROXY_PORT,
  idleTimeout: 120,
  async fetch(req, srv) {
    const url = new URL(req.url);

    if (url.pathname === "/__ctl") {
      const set = url.searchParams.get("set");
      if (set) writeFileSync(FLAG, set);
      if (url.searchParams.get("close") === "1") {
        for (const up of upstreams) { try { up.close(4000, "proxy drop"); } catch { /* */ } }
        upstreams.clear();
      }
      // 只踢最老的一条：验证"某个窗口断线、其它窗口不受影响"的跨窗口场景。
      if (url.searchParams.get("closeOldest") === "1") {
        const oldest = upstreams.values().next().value;
        if (oldest) { try { oldest.close(4000, "proxy drop oldest"); } catch { /* */ } upstreams.delete(oldest); }
      }
      return Response.json({ ok: true, flag: flag(), upstreams: upstreams.size, stubHits });
    }

    const isUpgrade = req.headers.get("upgrade")?.toLowerCase() === "websocket";
    if (isUpgrade) {
      if (flag().includes("block")) return new Response("ws blocked", { status: 503 });
      const protocols = (req.headers.get("sec-websocket-protocol") ?? "")
        .split(",").map((s) => s.trim()).filter(Boolean);
      const upgraded = srv.upgrade(req, { data: { path: url.pathname, protocols } });
      return upgraded ? undefined : new Response("upgrade failed", { status: 400 });
    }

    const headers = new Headers(req.headers);
    headers.delete("host");
    headers.delete("content-length");
    const res = await fetch(UP + url.pathname + url.search, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
      redirect: "manual",
    });
    return new Response(res.body, { status: res.status, headers: res.headers });
  },
  websocket: {
    open(ws) {
      // 必须带 subprotocol：后端就靠它拿 token，丢了会走成 401/4001 分支。
      const upstream = new WebSocket(UP.replace("http", "ws") + ws.data.path, ws.data.protocols);
      ws.data.upstream = upstream;
      upstreams.add(upstream);
      upstream.onmessage = (event) => { try { ws.send(event.data); } catch { /* */ } };
      upstream.onclose = (event) => {
        upstreams.delete(upstream);
        try { ws.close(event.code, event.reason); } catch { /* */ }
      };
      upstream.onerror = () => { try { ws.close(4000, "upstream error"); } catch { /* */ } };
    },
    message(ws, message) {
      const upstream = ws.data.upstream;
      if (upstream && upstream.readyState === WebSocket.OPEN) upstream.send(message);
    },
    close(ws, code, reason) {
      const upstream = ws.data.upstream;
      upstreams.delete(upstream);
      try { upstream?.close(code, reason); } catch { /* */ }
    },
  },
});
console.log(`ws proxy on ${server.port} -> ${UP}`);
