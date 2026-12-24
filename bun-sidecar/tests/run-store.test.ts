import { describe, expect, test, beforeEach, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeAgentStoreDbs } from "../src/store/agent-store";
import { createAgentRun, getAgentRun, listAgentRuns, updateAgentRun } from "../src/store/run-store";

const dir = mkdtempSync(join(tmpdir(), "maxma-runs-"));
process.env.MAXMA_AGENT_STORE_DB = join(dir, "store.db");
beforeEach(() => closeAgentStoreDbs());
afterAll(() => { closeAgentStoreDbs(); rmSync(dir, { recursive: true, force: true }); });

describe("run store", () => {
  test("enforces legal state transitions and caps lists", () => {
    const run = createAgentRun({ sessionId: "s" });
    expect(updateAgentRun(run.id, { state: "running" }).startedAt).not.toBeNull();
    expect(updateAgentRun(run.id, { state: "succeeded" }).finishedAt).not.toBeNull();
    expect(() => updateAgentRun(run.id, { state: "running" })).toThrow("Invalid run transition");
    expect(listAgentRuns("s", 500)).toHaveLength(1);
  });

  test("keeps lifecycle receipt IDs and terminal state immutable", () => {
    const run = createAgentRun({ id: "scoped", runId: "call-1", sessionId: "s", state: "succeeded", materialIds: ["m1"], objectIds: ["o1"] });
    expect(run).toMatchObject({ runId: "call-1", state: "succeeded", materialIds: ["m1"], objectIds: ["o1"] });
    expect(() => updateAgentRun(run.id, { state: "running" }, "s")).toThrow("Invalid run transition");
    expect(() => updateAgentRun(run.id, { state: "failed" }, "other")).toThrow("Run session mismatch");
  });
});
