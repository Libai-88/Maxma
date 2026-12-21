import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createAnnotationRoutes, resetAnnotationDbForTest } from "../src/routes/annotations";

let dataDir = "";
let prevDataDir: string | undefined;
let app: ReturnType<typeof createAnnotationRoutes>;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-annotations-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  app = createAnnotationRoutes();
});

afterEach(() => {
  resetAnnotationDbForTest();
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function thread(overrides: Record<string, unknown> = {}) {
  return {
    id: "ann_1",
    sessionId: "s1",
    target: {
      surface: "office",
      label: "report.docx · 第 1 段",
      path: "report.docx",
      format: "docx",
      rootId: "root1",
      fileHash: "hash-a",
      quote: "第三季度收入增长",
      meta: { 段落: "第 1 段" },
    },
    comment: "改成更简洁的结论",
    status: "sent",
    createdAt: 1000,
    updatedAt: 2000,
    messages: [
      { id: "msg_1", role: "user", content: "改成更简洁的结论", createdAt: 1000 },
      {
        id: "msg_2",
        role: "assistant",
        content: "已修改该段。",
        createdAt: 2000,
        meta: { tools: ["edit_office_file"], files: ["report.docx"] },
      },
    ],
    ...overrides,
  };
}

async function sync(body: unknown) {
  return app.request("/api/annotations/sync", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("工作台批注 SQLite 路由", () => {
  test("按 session 落盘并恢复线程、目标与消息元数据", async () => {
    const save = await sync({ session_id: "s1", threads: [thread()] });
    expect(save.status).toBe(200);
    expect(await save.json()).toMatchObject({ ok: true, count: 1 });

    const res = await app.request("/api/annotations?session_id=s1");
    expect(res.status).toBe(200);
    const payload = await res.json() as { threads: Array<Record<string, unknown>> };
    expect(payload.threads).toHaveLength(1);
    expect(payload.threads[0]).toMatchObject({
      id: "ann_1",
      sessionId: "s1",
      comment: "改成更简洁的结论",
      status: "sent",
      target: { surface: "office", label: "report.docx · 第 1 段", meta: { 段落: "第 1 段" } },
    });
    const messages = payload.threads[0]?.messages as Array<Record<string, unknown>>;
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({
      role: "assistant",
      meta: { tools: ["edit_office_file"], files: ["report.docx"] },
    });
    expect(messages[1]?.meta).toBeDefined();
  });

  test("再次同步按 session 整体替换线程，并与其他 session 隔离", async () => {
    await sync({ session_id: "s1", threads: [thread()] });
    await sync({ session_id: "s2", threads: [thread({ id: "ann_2", sessionId: "s2", comment: "另一个会话" })] });
    const replace = await sync({ session_id: "s1", threads: [thread({ id: "ann_3", comment: "替换后的批注" })] });
    expect(replace.status).toBe(200);

    const first = await app.request("/api/annotations?session_id=s1");
    const firstBody = await first.json() as { threads: Array<Record<string, unknown>> };
    expect(firstBody.threads.map((item) => item.id)).toEqual(["ann_3"]);
    expect(firstBody.threads[0]?.comment).toBe("替换后的批注");

    const second = await app.request("/api/annotations?session_id=s2");
    const secondBody = await second.json() as { threads: Array<Record<string, unknown>> };
    expect(secondBody.threads.map((item) => item.id)).toEqual(["ann_2"]);
  });

  test("拒绝非法请求并过滤异常线程字段", async () => {
    expect((await app.request("/api/annotations")).status).toBe(400);
    expect((await sync({ session_id: "s1" })).status).toBe(400);
    expect((await sync({ session_id: "s1", threads: [{ id: "bad", target: { surface: "office" }, comment: "x" }] })).status).toBe(200);

    const res = await app.request("/api/annotations?session_id=s1");
    const payload = await res.json() as { threads: unknown[] };
    expect(payload.threads).toHaveLength(0);
  });
});
