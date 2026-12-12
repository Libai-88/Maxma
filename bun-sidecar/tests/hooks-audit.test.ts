/** 钩子审计改异步批量后：入队不立即落盘，flush 后按序完整写入。 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { recordHookRun } from "../src/kernel/hooks/audit";
import { agentAuditDir } from "../src/kernel/agent-audit";
import { flushLogSink } from "../../bun-shared/log-sink";

let dataDir = "";
const previousDataDir = process.env.MAXMA_DATA_DIR;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-hooks-audit-"));
  process.env.MAXMA_DATA_DIR = dataDir;
});

afterEach(() => {
  if (previousDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = previousDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("钩子审计异步写", () => {
  test("flush 后按序写入，行尾只有一个换行", async () => {
    const file = path.join(agentAuditDir(), "hooks_audit.jsonl");
    recordHookRun({
      sessionId: "s1",
      toolName: "bash",
      summary: "两条钩子",
      records: [
        { hook: "a", ok: true },
        { hook: "b", ok: false },
      ] as never,
    });
    expect(fs.existsSync(file)).toBe(false);
    await flushLogSink();
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]?.hook).toBe("a");
    expect(lines[1]?.hook).toBe("b");
    expect(lines[0]?.session_id).toBe("s1");
  });
});
