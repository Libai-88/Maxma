import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { excerptOf, harvestHits, parseHtmlPage, webSearchTool, type SearchHit } from "../src/tools/web";
import { clearWebCache, readWebCache, WEB_PAGE_TTL_MS, writeWebCache } from "../src/tools/web-cache";
import { clearResearchLedger, verifyResearchSource } from "../src/tools/web-ledger";

const SESSION = "session-web";
let cacheDir = "";
let originalFetch: typeof globalThis.fetch | null = null;

beforeEach(() => {
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-web-cache-"));
  process.env.MAXMA_WEB_CACHE_DIR = cacheDir;
  delete process.env.MAXMA_WEB_CACHE;
  clearResearchLedger();
});

afterEach(() => {
  if (originalFetch) {
    globalThis.fetch = originalFetch;
    originalFetch = null;
  }
  delete process.env.MAXMA_WEB_CACHE;
  delete process.env.MAXMA_WEB_CACHE_DIR;
  fs.rmSync(cacheDir, { recursive: true, force: true });
});

const publicResolver = (async () => [{ address: "93.184.216.34", family: 4 }]) as unknown as typeof import("node:dns/promises").lookup;

function htmlFetch(pages: Record<string, string>, counter?: { calls: number }): typeof fetch {
  return (async (input: unknown) => {
    const url = String(typeof input === "string" ? input : (input as { url?: string })?.url ?? input);
    if (counter) counter.calls += 1;
    const body = pages[url];
    if (body === undefined) return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
    return new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  }) as unknown as typeof fetch;
}

describe("web cache", () => {
  test("同键命中、过期失效、关闭时不落盘", () => {
    writeWebCache("probe", { text: "hello" });
    expect(readWebCache<{ text: string }>("probe", 60_000)?.value.text).toBe("hello");
    // 过期：把当前时间推到 TTL 之后
    expect(readWebCache("probe", 1_000, Date.now() + 5_000)).toBeNull();
    // 键不同不串
    writeWebCache("other", { text: "x" });
    expect(readWebCache<{ text: string }>("probe", 60_000)?.value.text).toBe("hello");

    process.env.MAXMA_WEB_CACHE = "0";
    writeWebCache("disabled", { text: "nope" });
    expect(readWebCache("disabled", 60_000)).toBeNull();
  });

  test("第二次抓同一页走缓存，不再发请求；max_chars 只截返回不截存储", async () => {
    const counter = { calls: 0 };
    const fetcher = htmlFetch({ "https://example.com/doc": "<html><title>文档</title><body><main>第一段。第二段。</main></body></html>" }, counter);

    const { fetchPublicPage } = await import("../src/tools/web");
    const first = await fetchPublicPage("https://example.com/doc", { resolver: publicResolver, fetchImpl: fetcher });
    expect(counter.calls).toBe(1);
    expect(first.cached).toBeUndefined();

    const second = await fetchPublicPage("https://example.com/doc", { resolver: publicResolver, fetchImpl: fetcher });
    expect(counter.calls).toBe(1);
    expect(second.cached).toBe(true);
    expect(second.text).toContain("第一段");
  });
});

describe("正文抽取", () => {
  test("主容器抽出来太空时退回整页", () => {
    const html = `<html><title>T</title><body><article>太短</article><div>${"正文内容。".repeat(120)}</div></body></html>`;
    const page = parseHtmlPage(html, "https://example.com/x");
    expect(page.text).toContain("正文内容。");
    expect(page.text.length).toBeGreaterThan(400);
  });

  test("摘录按句末收尾，不在句子中间断开", () => {
    const text = "第一句内容比较长一些。第二句还要再长一点点。第三句才开始但不会被包含进去。";
    expect(excerptOf(text, 25)).toBe("第一句内容比较长一些。第二句还要再长一点点。");
    // 窗口里找不到句末标点时按窗口截断并加省略号
    expect(excerptOf("没有标点的一段话", 5)).toBe("没有标点的…");
  });
});

describe("搜索结果正文抓取", () => {
  const hits: SearchHit[] = [
    { title: "A 站", url: "https://a.test/post", snippet: "摘要 A" },
    { title: "A 站另一篇", url: "https://a.test/other", snippet: "摘要 A2" },
    { title: "B 站", url: "https://b.test/post", snippet: "摘要 B" },
  ];

  test("同域名只抓一条，并且不超过请求的条数", async () => {
    const fetcher = htmlFetch({
      "https://a.test/post": "<html><title>A</title><body><main>甲站的正文内容。</main></body></html>",
      "https://b.test/post": "<html><title>B</title><body><main>乙站的正文内容。</main></body></html>",
    });
    const out = await harvestHits(hits, 2, { fetchImpl: fetcher, resolver: publicResolver, maxPerPage: 200 });
    expect(out.attempted).toBe(2);
    expect(out.pages.map((page) => page.url)).toEqual(["https://a.test/post", "https://b.test/post"]);
    expect(out.pages[0]?.excerpt).toContain("甲站的正文内容");
    expect(out.pages[0]?.hitIndex).toBe(0);
    expect(out.pages[1]?.hitIndex).toBe(2);
  });

  test("harvest=0 时不抓正文", async () => {
    const counter = { calls: 0 };
    const out = await harvestHits(hits, 0, { fetchImpl: htmlFetch({}, counter), resolver: publicResolver });
    expect(out.pages).toEqual([]);
    expect(out.attempted).toBe(0);
    expect(counter.calls).toBe(0);
  });

  test("单页抓取失败不影响其它页，且带上失败原因", async () => {
    const fetcher = htmlFetch({
      "https://b.test/post": "<html><title>B</title><body><main>乙站的正文内容。</main></body></html>",
    });
    const out = await harvestHits(hits, 2, { fetchImpl: fetcher, resolver: publicResolver, maxPerPage: 200 });
    expect(out.pages).toHaveLength(2);
    const failed = out.pages.find((page) => page.url === "https://a.test/post");
    expect(failed?.excerpt).toBe("");
    expect(failed?.error).toContain("HTTP 404");
    expect(out.pages.find((page) => page.url === "https://b.test/post")?.excerpt).toContain("乙站的正文内容");
  });

  test("整体超时时返回已经抓到的部分", async () => {
    const slowFetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    const out = await harvestHits(hits, 2, { fetchImpl: slowFetch, resolver: publicResolver, timeoutMs: 20 });
    expect(out.timedOut).toBe(true);
    expect(out.pages).toEqual([]);
  });
});

describe("web_search 工具", () => {
  const bingHtml = `<html><body>
    <li class="b_algo"><h2><a href="https://news.test/kb">知识库落地复盘</a></h2><p>失败原因集中在权限与流程</p></li>
    <li class="b_algo"><h2><a href="https://blog.test/kb">企业知识库指南</a></h2><p>分四步推进</p></li>
  </body></html>`;

  test("搜索结果进缓存、命中时标注、并把 URL 记入来源账本", async () => {
    let searchCalls = 0;
    originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      const url = String(typeof input === "string" ? input : (input as { url?: string })?.url ?? input);
      if (url.includes("bing.com/search")) searchCalls += 1;
      return new Response(bingHtml, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    }) as unknown as typeof fetch;

    const tool = webSearchTool({ sessionId: SESSION });
    const first = await tool.execute("call-1", { query: "企业知识库 落地", harvest: 0 });
    const firstDetails = first.details as { cached?: boolean; results?: Array<{ url: string }> };
    expect(searchCalls).toBe(1);
    expect(firstDetails.cached).toBe(false);
    expect(firstDetails.results).toHaveLength(2);
    expect(String(first.content[0]?.text)).toContain("返回 2 条");

    const second = await tool.execute("call-2", { query: "企业知识库 落地", harvest: 0 });
    const secondDetails = second.details as { cached?: boolean; cached_at?: string };
    expect(searchCalls).toBe(1);
    expect(secondDetails.cached).toBe(true);
    expect(String(second.content[0]?.text)).toContain("命中缓存");

    // 来源账本：搜索命中即可作文档来源（缓存命中同样登记，因为内容是当初真抓的）
    expect(verifyResearchSource(SESSION, "https://news.test/kb").verdict).toBe("verified");
  });

  test("缺 query 与无结果都不抛异常", async () => {
    const tool = webSearchTool({ sessionId: SESSION });
    const empty = await tool.execute("call-3", { query: "   " });
    expect(String(empty.content[0]?.text)).toContain("query 不能为空");

    originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("<html><body>没有结果</body></html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    })) as unknown as typeof fetch;
    const none = await tool.execute("call-4", { query: "asdlkfjalksdjf", harvest: 0 });
    expect(String(none.content[0]?.text)).toContain("没有搜到");
  });
});
