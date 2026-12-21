/**
 * 记忆编辑/删除的留痕与更新时间回归测试。
 *
 * 此前 persona/project 层的 PUT 只改 description/theme，不写 latest_update_time，
 * 界面「更新」列永远显示首次写入时间；「变更记录」也只有导入与裁决两类，
 * 用户改了什么、删了什么查不到。
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-mem-"));
process.env.MAXMA_DATA_DIR = dataDir;

let app: import("hono").Hono;
let store: typeof import("../src/services/memory-store");

beforeAll(async () => {
  const db = await import("../src/db/core");
  db.initializeDatabase();
  store = await import("../src/services/memory-store");
  const routes = await import("../src/routes/memory");
  app = routes.createMemoryRoutes();
});

afterAll(() => {
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

function jsonInit(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function readLedger(): Promise<Array<Record<string, unknown>>> {
  const res = await app.request("/api/memory/conflicts");
  return (await res.json()) as Array<Record<string, unknown>>;
}

describe("记忆更新时间", () => {
  test("persona 层编辑后 latest_update_time 会变", async () => {
    const created = store.addMemory({ scope: "persona", content: "原始内容", category: "偏好" });
    const before = created.updatedAt;
    // 时间戳精确到秒，等一秒才能看出差异。
    await new Promise((resolve) => setTimeout(resolve, 1100));

    const res = await app.request(
      `/api/memory/${created.id}?scope=persona`,
      { ...jsonInit({ content: "改后的内容" }), method: "PUT" },
    );
    expect(res.status).toBe(200);

    const facts = store.listMemories("persona");
    const target = facts.find((fact) => fact.id === created.id);
    expect(target).toBeDefined();
    expect(target!.content).toBe("改后的内容");
    expect(target!.updatedAt).not.toBe(before);
  });

  test("project 层编辑后 latest_update_time 会变", async () => {
    const created = store.addMemory({
      scope: "project",
      key: "demo",
      content: "项目原始",
      category: "约定",
    });
    const before = created.updatedAt;
    await new Promise((resolve) => setTimeout(resolve, 1100));

    const res = await app.request(
      `/api/memory/${created.id}?scope=project&source=demo`,
      { ...jsonInit({ content: "项目改后" }), method: "PUT" },
    );
    expect(res.status).toBe(200);

    const facts = store.listMemories("project");
    const target = facts.find((fact) => fact.id === created.id);
    expect(target!.content).toBe("项目改后");
    expect(target!.updatedAt).not.toBe(before);
  });
});

describe("变更记录覆盖日常编辑与删除", () => {
  test("编辑会写入一条 update 记录", async () => {
    const created = store.addMemory({ scope: "persona", content: "待编辑", category: "偏好" });
    await app.request(
      `/api/memory/${created.id}?scope=persona`,
      { ...jsonInit({ content: "已编辑" }), method: "PUT" },
    );
    const ledger = await readLedger();
    const record = ledger.find((item) => item.action === "update" && item.id === created.id);
    expect(record).toBeDefined();
    expect(record!.scope).toBe("persona");
  });

  test("删除会写入一条 delete 记录", async () => {
    const created = store.addMemory({ scope: "persona", content: "待删除", category: "偏好" });
    const res = await app.request(`/api/memory/${created.id}?scope=persona`, { method: "DELETE" });
    expect(res.status).toBe(200);
    const ledger = await readLedger();
    const record = ledger.find((item) => item.action === "delete" && item.id === created.id);
    expect(record).toBeDefined();
  });

  test("session 层编辑也会留痕", async () => {
    const created = store.addMemory({
      scope: "session",
      key: "sess1",
      content: "会话原始",
      category: "事件",
    });
    await app.request(
      `/api/memory/${created.id}?scope=session&source=sess1`,
      { ...jsonInit({ content: "会话改后" }), method: "PUT" },
    );
    const ledger = await readLedger();
    const record = ledger.find((item) => item.action === "update" && item.id === created.id);
    expect(record).toBeDefined();
    expect(record!.scope).toBe("session");
  });

  test("记录里带来源与分类，便于定位是哪条", async () => {
    const created = store.addMemory({
      scope: "project",
      key: "demo2",
      content: "定位测试",
      category: "约定",
    });
    await app.request(
      `/api/memory/${created.id}?scope=project&source=demo2`,
      { ...jsonInit({ content: "改后", category: "新分类" }), method: "PUT" },
    );
    const ledger = await readLedger();
    const record = ledger.find((item) => item.action === "update" && item.id === created.id);
    expect(record!.source).toBe("demo2");
    expect(record!.category).toBe("新分类");
  });

  test("导入与裁决记录不受影响", async () => {
    store.appendConflictDecision({ action: "resolve", ids: ["a", "b"], kept: "a" });
    const ledger = await readLedger();
    expect(ledger.some((item) => item.action === "resolve")).toBe(true);
  });
});

describe("会话层缺 id 的历史条目", () => {
  test("id 用内容哈希兜底，删除前一条后其余 id 不变", async () => {
    const dir = store.sessionsDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "legacy.jsonl"),
      [
        JSON.stringify({ content: "第一条" }),
        JSON.stringify({ content: "第二条" }),
      ].join("\n") + "\n",
      "utf8",
    );
    const before = store.listMemories("session").filter((f) => f.source === "legacy");
    expect(before).toHaveLength(2);
    const secondId = before[1]!.id;

    const res = await app.request(
      `/api/memory/${encodeURIComponent(before[0]!.id)}?scope=session&source=legacy`,
      { method: "DELETE" },
    );
    expect(res.status).toBe(200);

    const after = store.listMemories("session").filter((f) => f.source === "legacy");
    expect(after).toHaveLength(1);
    expect(after[0]!.id).toBe(secondId);
  });
});

describe("编辑长度上限与新建一致", () => {
  test("content 超过 4000 字符返回 400", async () => {
    const created = store.addMemory({ scope: "persona", content: "短", category: "偏好" });
    const res = await app.request(
      `/api/memory/${created.id}?scope=persona`,
      { ...jsonInit({ content: "长".repeat(4001) }), method: "PUT" },
    );
    expect(res.status).toBe(400);
  });
});
