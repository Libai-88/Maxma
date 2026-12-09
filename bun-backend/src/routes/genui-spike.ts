/**
 * routes/genui-spike.ts — 生成式 UI 验证用的上游转发端点（spike 专用）。
 *
 * ## 为什么需要它
 *
 * 本机 Magpie 网关（127.0.0.1:3425）不回 CORS 头，浏览器直连会被拦。
 * spike 页跑在 Maxma 自己的 origin 上，所以由后端转发一次——这也更接近
 * 真实架构：模型调用本来就该在服务端发生，密钥不进浏览器。
 *
 * ## 边界
 *
 * - 只允许转发到本机回环地址（`127.0.0.1` / `localhost` / `[::1]`），
 *   不接受任意 URL，避免变成开放代理。
 * - 只支持 `stream: true` 的 OpenAI 兼容 chat/completions 形状。
 * - 这是 spike 端点；生成式 UI 真正接入时应复用 providers 的凭据体系，
 *   而不是把这个转发器留在生产里。
 */
import { Hono } from "hono";

const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const UPSTREAM_TIMEOUT = 120_000;

function loopbackBase(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!ALLOWED_HOSTS.has(url.hostname)) return null;
  return url.toString().replace(/\/+$/, "");
}

export function createGenUiSpikeRoutes(): Hono {
  const app = new Hono();

  app.post("/api/genui-spike/stream", async (c) => {
    const body = (await c.req.json().catch(() => null)) as
      | { base_url?: unknown; model?: unknown; messages?: unknown; system?: unknown; prompt?: unknown }
      | null;
    if (!body) return c.json({ detail: "请求体不是 JSON" }, 400);

    const base = loopbackBase(body.base_url);
    if (!base) return c.json({ detail: "base_url 只允许本机回环地址" }, 400);

    const model = typeof body.model === "string" ? body.model.trim() : "";
    if (!model) return c.json({ detail: "缺少 model" }, 400);

    const messages = Array.isArray(body.messages)
      ? body.messages
      : typeof body.system === "string" && typeof body.prompt === "string"
        ? [
            { role: "system", content: body.system },
            { role: "user", content: body.prompt },
          ]
        : null;
    if (!messages) return c.json({ detail: "缺少 messages（或 system + prompt）" }, 400);

    let upstream: Response;
    try {
      upstream = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, messages, stream: true }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[genui-spike] 上游不可达: ${msg}`);
      return c.json({ detail: `上游不可达：${msg}` }, 502);
    }

    if (!upstream.ok || !upstream.body) {
      const text = await upstream.text().catch(() => "");
      console.warn(`[genui-spike] 上游 HTTP ${upstream.status}: ${text.slice(0, 200)}`);
      return c.json({ detail: `上游 HTTP ${upstream.status}`, upstream: text.slice(0, 500) }, 502);
    }

    // 原样把 SSE 流转发出去，前端按 data: 行解析。
    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": upstream.headers.get("Content-Type") ?? "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  });

  return app;
}
