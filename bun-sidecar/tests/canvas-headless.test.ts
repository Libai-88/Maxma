import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { closeAgentStoreDbs } from "../src/store/agent-store";
import { runCanvasHeadless } from "../src/canvas/headless";
import { normalizeRunbookState } from "../../web/src/lib/runbook";

const originalDb = process.env.MAXMA_AGENT_STORE_DB;
const dirs: string[] = [];

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-canvas-headless-"));
  dirs.push(dir);
  closeAgentStoreDbs();
  process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "agent-store.db");
}

afterEach(() => {
  closeAgentStoreDbs();
  if (originalDb === undefined) delete process.env.MAXMA_AGENT_STORE_DB;
  else process.env.MAXMA_AGENT_STORE_DB = originalDb;
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("画布无面板基础通路", () => {
  test("初始化、添加文字/形状、更新、删除并广播 revision", async () => {
    freshStore();
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const context = { sessionId: "canvas-1", sendEvent: (_sid: string, event: { type: string; payload: Record<string, unknown> }) => events.push(event) };
    const initial = await runCanvasHeadless(context, "read", {});
    expect(initial.ok).toBe(true);
    const applied = await runCanvasHeadless(context, "apply", { operations: [
      { op: "add_text", text: "标题", x: 10, y: 20 },
      { op: "add_shape", shape: "rect", width: 300, height: 160 },
    ] });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.result.revision).toBe(0);
    expect(applied.result.addedIds).toHaveLength(2);
    const textId = (applied.result.addedIds as string[])[0];
    const updated = await runCanvasHeadless(context, "apply", { operations: [{ op: "update", id: textId, patch: { color: "#123456" } }] });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.result.revision).toBe(1);
    const removed = await runCanvasHeadless(context, "apply", { operations: [{ op: "remove", id: textId }] });
    expect(removed.ok).toBe(true);
    expect(events.filter((event) => event.type === "canvas_project_patch")).toHaveLength(3);
  });

  test("research written headlessly survives renderer normalization and duplicate replay", async () => {
    freshStore();
    const context = { sessionId: "canvas-research", sendEvent() {} };
    const finding = { kind: "fact", question: "Q", finding: "Evidence", source: "用户提供", materialIds: ["mat_test"], researchId: "research:a", runId: "chat:a" };
    const operations = [{ op: "add_research", findings: [finding] }];
    expect(await runCanvasHeadless(context, "apply", { operations })).toMatchObject({ ok: true, result: { revision: 0, changed: true } });
    expect(await runCanvasHeadless(context, "apply", { operations })).toMatchObject({ ok: true, result: { revision: 0, changed: false } });
    const read = await runCanvasHeadless(context, "read", {});
    expect(read.ok && normalizeRunbookState(read.result.runbook)?.research).toEqual([finding]);
  });

  test("导出明确要求浏览器面板", async () => {
    freshStore();
    const result = await runCanvasHeadless({ sessionId: "canvas-2", sendEvent: () => {} }, "export", {});
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("浏览器画布") });
  });
});
