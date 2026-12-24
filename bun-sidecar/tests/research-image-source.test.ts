import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addMaterial, closeAgentStoreDbs, getMaterial, listMaterials } from "../src/store/agent-store";
import { materialResearchTool } from "../src/tools/material-research";
import { searchWikimediaImages } from "../src/tools/deck-assets";
import { clearMaterialResearch } from "../src/tools/material-research-ledger";
import { resolveResearchProxy, resetResearchProxyCacheForTests } from "../src/tools/research-proxy";

let directory = "";
const saved = { db: process.env.MAXMA_AGENT_STORE_DB, data: process.env.MAXMA_DATA_DIR, root: process.env.MAXMA_PROJECT_ROOT };

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-research-img-"));
  closeAgentStoreDbs();
  resetResearchProxyCacheForTests();
  process.env.MAXMA_AGENT_STORE_DB = path.join(directory, "agent-store.db");
  process.env.MAXMA_DATA_DIR = directory;
  process.env.MAXMA_PROJECT_ROOT = directory;
});

afterEach(() => {
  clearMaterialResearch("s-img");
  closeAgentStoreDbs();
  for (const [key, value] of [["MAXMA_AGENT_STORE_DB", saved.db], ["MAXMA_DATA_DIR", saved.data], ["MAXMA_PROJECT_ROOT", saved.root]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetResearchProxyCacheForTests();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("resolveResearchProxy honors env proxy and NO_PROXY without leaking socks-only values", () => {
  const env = { HTTPS_PROXY: "http://127.0.0.1:7888", NO_PROXY: "localhost,internal.local" };
  expect(resolveResearchProxy("https://commons.wikimedia.org/w/api.php", env)).toBe("http://127.0.0.1:7888");
  expect(resolveResearchProxy("https://internal.local/page", env)).toBeUndefined();
  const socksResult = resolveResearchProxy("https://commons.wikimedia.org/", { HTTPS_PROXY: "socks5://127.0.0.1:1080", NO_PROXY: "commons.wikimedia.org" });
  expect(socksResult).toBeUndefined();
});

test("public image search accepts thumb.wikimedia.org URLs, strips utm, stores provenance and reuses by materialId", async () => {
  const sessionId = "s-img";
  const text = addMaterial({
    sessionId,
    kind: "text",
    title: "LHC 隧道周长速查",
    content: "LHC 环形隧道周长约 27 公里，位于法国与瑞士边界地下。",
    source: "用户提供：预置事实",
  });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=", "base64");
  const requested: string[] = [];
  const fetchImpl = (async (input) => {
    const raw = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    requested.push(raw);
    if (raw.startsWith("https://commons.wikimedia.org/w/api.php")) {
      return Response.json({ query: { pages: { "101": {
        title: "File:LHC-tunnel-aerial.jpg",
        imageinfo: [{
          url: "https://upload.wikimedia.org/wikipedia/commons/9/90/LHC-tunnel-aerial.jpg",
          thumburl: "https://thumb.wikimedia.org/wikipedia/commons/thumb/9/90/LHC-tunnel-aerial.jpg/960px-LHC-tunnel-aerial.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail",
          descriptionurl: "https://commons.wikimedia.org/wiki/File:LHC-tunnel-aerial.jpg",
          mime: "image/jpeg",
          extmetadata: { Artist: { value: "<a href='/wiki/User:Example'>Jane Doe</a>" }, LicenseShortName: { value: "CC BY-SA 4.0" } },
        }],
      } } } });
    }
    expect(raw).toBe("https://thumb.wikimedia.org/wikipedia/commons/thumb/9/90/LHC-tunnel-aerial.jpg/960px-LHC-tunnel-aerial.jpg");
    return new Response(png, { headers: { "content-type": "image/jpeg", "content-length": String(png.length) } });
  }) as typeof fetch;

  const tool = materialResearchTool({ sessionId, fetchImpl });
  const input = {
    task: "LHC 环形隧道周长 27 公里", needs: ["LHC 隧道周长"],
    includeImages: true, imageQuery: "LHC tunnel aerial", imageCount: 1,
  };
  const bodyOf = (result: { content: unknown[] }) => JSON.parse((result.content[0] as { text: string }).text);
  const first = bodyOf(await tool.execute("img-1", input));
  expect(first.status).toBe("researched");
  expect(first.matchedMaterialIds).toContain(text.id);
  expect(first.researched).toBe(true);
  expect(first.gaps).toEqual([]);
  expect(requested.some((u) => u.startsWith("https://commons.wikimedia.org/w/api.php"))).toBe(true);
  // 文字需求已被本地材料覆盖，不应发起网页文字搜索。
  expect(requested.filter((u) => !u.startsWith("https://commons.wikimedia.org/"))).toHaveLength(1);

  expect(first.materialIds).toHaveLength(2);
  const imageId = first.materialIds.find((id: string) => id !== text.id)!;
  const image = getMaterial(imageId, sessionId);
  expect(image?.kind).toBe("image");
  expect(image?.source).toBe("https://commons.wikimedia.org/wiki/File:LHC-tunnel-aerial.jpg");
  expect(image?.title).toContain("LHC-tunnel-aerial");
  expect(image?.summary).toContain("Jane Doe");
  expect(image?.summary).toContain("CC BY-SA 4.0");
  expect(image?.content.startsWith("data:image/jpeg;base64,")).toBe(true);

  const beforeReuse = requested.length;
  const second = bodyOf(await tool.execute("img-2", input));
  expect(second.status).toBe("reused");
  expect(second.researched).toBe(false);
  expect(second.materialIds).toContain(imageId);
  expect(requested.length).toBe(beforeReuse);
  expect(listMaterials(sessionId, { kind: "image" }).filter((item) => item.source === image!.source)).toHaveLength(1);
});

test("Commons cirrussearch-too-busy-error (HTTP 200) falls back to Wikipedia media-list + imageinfo", async () => {
  const calls: string[] = [];
  const fetchImpl = (async (input) => {
    const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    calls.push(url);
    if (url.includes("generator=search")) {
      return Response.json({ error: { code: "cirrussearch-too-busy-error", info: "Search is currently too busy." } });
    }
    if (url.includes("/w/rest.php/v1/search/page")) return Response.json({ pages: [] });
    if (url.includes("action=opensearch")) return Response.json(["CERN", ["CERN", "CERN Accelerator"]]);
    if (url.includes("/api/rest_v1/page/media-list/")) {
      return Response.json({ items: [
        { title: "File:CERN_LHC_map.svg", type: "image" },
        { title: "File:CERN_aerial.jpg", type: "image" },
      ] });
    }
    if (url.includes("titles=")) {
      return Response.json({ query: { pages: { "55": {
        title: "File:CERN aerial.jpg",
        imageinfo: [{ thumburl: "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/CERN_aerial.jpg/960px-CERN_aerial.jpg",
          descriptionurl: "https://commons.wikimedia.org/wiki/File:CERN_aerial.jpg", mime: "image/jpeg",
          extmetadata: { Artist: { value: "CERN photographer" }, LicenseShortName: { value: "CC BY 4.0" } } }],
      } } } });
    }
    throw new Error(`unexpected url ${url}`);
  }) as typeof fetch;

  const rows = await searchWikimediaImages("CERN", 1, fetchImpl);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.title).toBe("CERN aerial.jpg");
  expect(rows[0]!.attribution).toBe("CERN photographer");
  expect(rows[0]!.license).toBe("CC BY 4.0");
  expect(rows[0]!.sourceUrl).toBe("https://commons.wikimedia.org/wiki/File:CERN_aerial.jpg");
  expect(calls.some((u) => u.includes("titles=") && !u.includes("generator=search"))).toBe(true);
});

test("Commons REST fallback preserves rank via pageids, and needs:[] only searches images without text web search", async () => {
  const calls: string[] = [];
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=", "base64");
  const fetchImpl = (async (input) => {
    const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    calls.push(url);
    if (url.includes("generator=search")) return Response.json({ error: { code: "cirrussearch-too-busy-error" } });
    if (url.includes("/w/rest.php/v1/search/page")) {
      return Response.json({ pages: [
        { id: 22, title: "Category:LHC" },
        { id: 11, title: "File:LHC_tunnel_1.jpg" },
        { id: 12, title: "File:LHC_tunnel_2.jpg" },
      ] });
    }
    if (url.includes("pageids=")) {
      expect(url).toContain("pageids=11%7C12");
      return Response.json({ query: { pages: {
        "11": { pageid: 11, title: "File:LHC tunnel 1.jpg", imageinfo: [{ thumburl: "https://thumb.wikimedia.org/t1.jpg", descriptionurl: "https://commons.wikimedia.org/wiki/File:LHC_tunnel_1.jpg", mime: "image/jpeg", extmetadata: { Artist: { value: "Author One" }, LicenseShortName: { value: "CC0" } } }] },
        "12": { pageid: 12, title: "File:LHC tunnel 2.jpg", imageinfo: [{ thumburl: "https://thumb.wikimedia.org/t2.jpg", descriptionurl: "https://commons.wikimedia.org/wiki/File:LHC_tunnel_2.jpg", mime: "image/jpeg", extmetadata: { Artist: { value: "Author Two" }, LicenseShortName: { value: "CC BY 2.0" } } }] },
      } } });
    }
    if (url === "https://thumb.wikimedia.org/t1.jpg" || url === "https://thumb.wikimedia.org/t2.jpg") {
      return new Response(png, { headers: { "content-type": "image/jpeg" } });
    }
    throw new Error(`unexpected network request: ${url}`);
  }) as typeof fetch;

  const result = await materialResearchTool({ sessionId: "s-img", fetchImpl }).execute("img-only", {
    task: "找一张 LHC 隧道公网实景照片入库",
    needs: [],
    include_images: true,
    imageQuery: "LHC tunnel",
    imageCount: 2,
  });
  const parsed = JSON.parse((result.content[0] as { text: string }).text);
  expect(parsed.status).toBe("researched");
  expect(parsed.gaps).toEqual([]);
  expect(parsed.materialIds).toHaveLength(2);
  expect(calls.filter((u) => u.includes("commons.wikimedia.org/w/api.php") && u.includes("generator=search"))).toHaveLength(1);
  // 除 Commons 检索/元数据接口与图片二进制外，没有任何网页文字搜索请求
  const nonCommons = calls.filter((u) => !u.includes("commons.wikimedia.org/"));
  expect(nonCommons.sort()).toEqual(["https://thumb.wikimedia.org/t1.jpg", "https://thumb.wikimedia.org/t2.jpg"]);
  const stored = listMaterials("s-img", { kind: "text" });
  expect(stored).toHaveLength(0);
});
