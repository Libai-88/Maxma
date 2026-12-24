import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveUserAnswer } from "../src/tools/ask-user";
import { deckApplyTool, type DeckToolContext } from "../src/tools/deck";
import { deckCommandBroker } from "../src/tools/deck-broker";
import {
  confirmFastMode,
  confirmSkipStages,
  guardedSkipStages,
  hasResearchInCall,
  researchGateFailure,
  sanitizeSkipOperations,
  userApprovedSkips,
  wantsFastMode,
} from "../src/tools/runbook-gates";
import {
  clearResearchLedger,
  ledgerSize,
  normalizeResearchUrl,
  recordWebFetch,
  recordWebSearch,
  verifyResearchSource,
} from "../src/tools/web-ledger";

const tempDirs: string[] = [];
const SESSION = "session-gates";

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  clearResearchLedger();
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-gates-"));
  tempDirs.push(dir);
  return dir;
}

function parse(result: { content: unknown[] }): Record<string, unknown> {
  return JSON.parse((result.content[0] as { text: string }).text);
}

describe("research source ledger", () => {
  test("URL 归一化忽略协议、www、查询参数与尾斜杠", () => {
    expect(normalizeResearchUrl("https://www.Example.com/a/b/?q=1#frag")).toBe("example.com/a/b");
    expect(normalizeResearchUrl("http://example.com")).toBe("example.com/");
    expect(normalizeResearchUrl("不是 URL")).toBeNull();
    expect(normalizeResearchUrl("ftp://example.com/x")).toBeNull();
  });

  test("编造的链接过不了核对，真抓过才算 verified", () => {
    expect(verifyResearchSource(SESSION, "https://example.test/case").verdict).toBe("unverified");
    recordWebFetch(SESSION, "https://example.test/case");
    expect(verifyResearchSource(SESSION, "https://www.example.test/case/?utm=1").verdict).toBe("verified");
    expect(verifyResearchSource(SESSION, "https://example.test/other").verdict).toBe("unverified");
    expect(ledgerSize(SESSION)).toBe(1);
  });

  test("搜索命中的 URL 也认；工作区文件算 local；明写用户提供算 user", () => {
    recordWebSearch(SESSION, ["https://news.test/report-2024"]);
    expect(verifyResearchSource(SESSION, "见 https://news.test/report-2024 第 3 段").verdict).toBe("verified");

    const dir = tempDir();
    const file = path.join(dir, "素材.md");
    fs.writeFileSync(file, "# 素材");
    expect(verifyResearchSource(SESSION, file, { cwd: dir }).verdict).toBe("local");
    expect(verifyResearchSource(SESSION, "素材.md", { cwd: dir }).verdict).toBe("local");

    expect(verifyResearchSource(SESSION, "用户提供").verdict).toBe("user");
    expect(verifyResearchSource(SESSION, "").verdict).toBe("unverified");
    expect(verifyResearchSource(SESSION, "行业公认如此").verdict).toBe("unverified");
  });
});

describe("runbook gate helpers", () => {
  test("只有 approvedBy=user 的跳过才算数", () => {
    expect([...userApprovedSkips({ skipped: [{ stage: "research", approvedBy: "model" }] })]).toEqual([]);
    expect([...userApprovedSkips({ skipped: [{ stage: "research", approvedBy: "user" }] })]).toEqual(["research"]);
    // 旧数据形态（字符串）没有审批人，不算用户确认
    expect([...userApprovedSkips({ skipped: ["research"] })]).toEqual([]);
    expect([...userApprovedSkips(undefined)]).toEqual([]);
  });

  test("研究闸门的放行条件", () => {
    expect(researchGateFailure(undefined, { hasResearchInCall: false })).toBeNull();
    expect(researchGateFailure({ mode: "fast", researchCount: 0 }, { hasResearchInCall: false })).toBeNull();
    expect(researchGateFailure({ researchCount: 2 }, { hasResearchInCall: false })).toBeNull();
    expect(researchGateFailure({ researchCount: 0 }, { hasResearchInCall: true })).toBeNull();
    expect(researchGateFailure(
      { researchCount: 0, skipped: [{ stage: "research", approvedBy: "user" }] },
      { hasResearchInCall: false },
    )).toBeNull();
    const blocked = researchGateFailure({ researchCount: 0, skipped: [] }, { hasResearchInCall: false });
    expect(blocked).toContain("还没有记录研究");
    expect(blocked).toContain("skip_stage");
  });

  test("识别受保护阶段的跳过、同调用研究、fast 模式", () => {
    expect(guardedSkipStages([{ op: "skip_stage", stages: ["brief", "research", "plan"] }])).toEqual(["research", "plan"]);
    expect(guardedSkipStages([{ op: "skip_stage", stages: ["brief"] }])).toEqual([]);
    expect(hasResearchInCall([{ op: "add_research", findings: [{ finding: "有结论" }] }])).toBe(true);
    expect(hasResearchInCall([{ op: "add_research", findings: [{ finding: "  " }] }])).toBe(false);
    expect(wantsFastMode([{ op: "set_mode", mode: "fast" }])).toBe(true);
    expect(wantsFastMode([{ op: "set_mode", mode: "guided" }])).toBe(false);
  });

  test("sanitize 会盖掉伪造的 approvedBy，并剔掉未获确认的受保护阶段", () => {
    const sanitized = sanitizeSkipOperations(
      [{ op: "skip_stage", stages: ["brief", "research"], approvedBy: "user", reason: "我编的" }],
      [],
    );
    expect(sanitized).toEqual([{ op: "skip_stage", stages: ["brief"], reason: "我编的", approvedBy: "user" }]);

    const approved = sanitizeSkipOperations([{ op: "skip_stage", stages: ["research"] }], ["research"]);
    expect(approved).toEqual([{ op: "skip_stage", stages: ["research"], approvedBy: "user" }]);

    // 全都是未获确认的受保护阶段 → 整条操作被丢掉
    expect(sanitizeSkipOperations([{ op: "skip_stage", stages: ["plan", "review"] }], [])).toEqual([]);
  });
});

describe("deck_apply 的闸门", () => {
  interface HarnessOptions {
    runbook?: Record<string, unknown>;
    answer?: string;
  }

  function harness(options: HarnessOptions = {}) {
    const applied: Record<string, unknown>[] = [];
    const asked: string[] = [];
    const context: DeckToolContext = {
      sessionId: SESSION,
      cwd: process.cwd(),
      sendEvent: (_sessionId, event) => {
        if (event.type === "ask_user") {
          asked.push(String(event.payload.question ?? ""));
          if (options.answer !== undefined) {
            resolveUserAnswer(String(event.payload.interaction_id), options.answer);
          }
          return;
        }
        if (event.type !== "deck_command") return;
        const requestId = String(event.payload.request_id);
        if (event.payload.action === "read") {
          deckCommandBroker.resolve(SESSION, {
            request_id: requestId,
            result: { runbook: options.runbook ?? { plan: [], researchCount: 0, skipped: [] } },
          });
          return;
        }
        if (event.payload.action === "apply") {
          applied.push(event.payload.args as Record<string, unknown>);
          deckCommandBroker.resolve(SESSION, {
            request_id: requestId,
            result: { changed: true, revision: 1, touchedSlideIds: [], addedSlideIds: [], addedElementIds: [], summary: { slides: [] } },
          });
        }
      },
    };
    return { tool: deckApplyTool(context), applied, asked };
  }

  test("没有研究记录时 set_outline 直接被拒，不打扰用户", async () => {
    const { tool, applied, asked } = harness({ runbook: { plan: [], researchCount: 0, skipped: [] } });
    const payload = parse(await tool.execute("call-1", {
      operations: [{ op: "set_outline", items: [{ title: "封面" }] }],
    }));
    expect(payload.ok).toBe(false);
    expect(String(payload.error)).toContain("还没有记录研究");
    expect(applied).toHaveLength(0);
    expect(asked).toHaveLength(0);
  });

  test("同一调用里 add_research + set_outline 可以放行", async () => {
    recordWebFetch(SESSION, "https://example.test/case");
    const { tool, applied } = harness({ runbook: { plan: [], researchCount: 0, skipped: [] } });
    const payload = parse(await tool.execute("call-2", {
      operations: [
        { op: "add_research", findings: [{ kind: "case", finding: "同类提案常用结论式标题", source: "https://example.test/case" }] },
        { op: "set_outline", items: [{ title: "封面" }] },
      ],
    }));
    expect(payload.ok).toBe(true);
    expect(applied).toHaveLength(1);
  });

  test("研究来源编造时 add_research 被拒", async () => {
    const { tool, applied } = harness();
    const payload = parse(await tool.execute("call-3", {
      operations: [{ op: "add_research", findings: [{ finding: "市场规模 120 亿", source: "https://made-up.test/report" }] }],
    }));
    expect(payload.ok).toBe(false);
    expect(String(payload.error)).toContain("来源未通过核对");
    expect(applied).toHaveLength(0);
  });

  test("跳过研究要用户点确认：拒绝时不转发，同意后落成 approvedBy=user", async () => {
    const declined = harness({
      runbook: { plan: [], researchCount: 0, skipped: [] },
      answer: "先补上",
    });
    const declinedPayload = parse(await declined.tool.execute("call-4", {
      operations: [{ op: "skip_stage", stages: ["research"], reason: "我觉得不用查" }],
    }));
    expect(declinedPayload.ok).toBe(false);
    expect(String(declinedPayload.error)).toContain("跳过未获用户确认");
    expect(declined.asked).toHaveLength(1);
    expect(declined.asked[0]).toContain("研究");
    expect(declined.applied).toHaveLength(0);

    const accepted = harness({
      runbook: { plan: [], researchCount: 0, skipped: [] },
      answer: "跳过这些阶段",
    });
    const acceptedPayload = parse(await accepted.tool.execute("call-5", {
      operations: [{ op: "skip_stage", stages: ["research"], reason: "内部快稿", approvedBy: "user" }],
    }));
    expect(acceptedPayload.ok).toBe(true);
    const forwarded = (accepted.applied[0]!.operations as Record<string, unknown>[])[0]!;
    expect(forwarded.approvedBy).toBe("user");
  });

  test("快速模式同样要用户点确认", async () => {
    const declined = harness({ runbook: { plan: [], researchCount: 0, skipped: [] }, answer: "保持引导模式" });
    const payload = parse(await declined.tool.execute("call-6", { operations: [{ op: "set_mode", mode: "fast" }] }));
    expect(payload.ok).toBe(false);
    expect(String(payload.error)).toContain("快速模式未获用户确认");
    expect(declined.applied).toHaveLength(0);
  });
});

describe("画布 apply 的闸门与演示同源", () => {
  test("canvas_apply 在无研究记录时也拒绝 set_outline", async () => {
    const { canvasApplyTool } = await import("../src/tools/canvas");
    const { canvasCommandBroker } = await import("../src/tools/canvas-broker");
    let applied = 0;
    const tool = canvasApplyTool({
      sessionId: SESSION,
      cwd: process.cwd(),
      sendEvent: (_sessionId, event) => {
        if (event.type !== "canvas_command") return;
        const requestId = String(event.payload.request_id);
        if (event.payload.action === "read") {
          canvasCommandBroker.resolve(SESSION, {
            request_id: requestId,
            result: { runbook: { plan: [], researchCount: 0, skipped: [] } },
          });
          return;
        }
        if (event.payload.action === "apply") {
          applied += 1;
          canvasCommandBroker.resolve(SESSION, { request_id: requestId, result: { changed: true } });
        }
      },
    });
    const payload = parse(await tool.execute("call-canvas-1", {
      operations: [{ op: "set_outline", items: [{ title: "海报主视觉" }] }],
    }));
    expect(payload.ok).toBe(false);
    expect(String(payload.error)).toContain("还没有记录研究");
    expect(applied).toBe(0);
  });
});

describe("确认卡助手", () => {
  test("跳过确认与快速模式确认各自用独立卡片文案", async () => {
    const asked: string[] = [];
    const sendEvent = (_sessionId: string, event: { type: string; payload: Record<string, unknown> }) => {
      if (event.type !== "ask_user") return;
      asked.push(String(event.payload.question ?? ""));
      resolveUserAnswer(String(event.payload.interaction_id), "跳过这些阶段");
    };
    expect(await confirmSkipStages({
      sessionId: SESSION,
      toolName: "deck_apply",
      stages: ["research", "plan"],
      reason: "内部快稿",
      sendEvent,
    })).toBe(true);
    expect(asked[0]).toContain("研究、大纲确认");
    expect(asked[0]).toContain("内部快稿");

    const answeredFast: string[] = [];
    const fastSend = (_sessionId: string, event: { type: string; payload: Record<string, unknown> }) => {
      if (event.type !== "ask_user") return;
      answeredFast.push(String(event.payload.question ?? ""));
      resolveUserAnswer(String(event.payload.interaction_id), "用快速模式");
    };
    expect(await confirmFastMode({ sessionId: SESSION, toolName: "deck_apply", sendEvent: fastSend })).toBe(true);
    expect(answeredFast[0]).toContain("快速模式");
  });
});
