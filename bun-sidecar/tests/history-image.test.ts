/**
 * HISTORY-IMAGE-001：历史大图不内联，按 image_ref 取回。
 */

import { describe, expect, test } from "bun:test";

import { rpcGetMessageImage, rpcGetMessages } from "../src/kernel/bridge/context-export";
import type { RpcContext } from "../src/kernel/bridge/shared";

function fakeContext(messages: unknown[], params: Record<string, unknown>): {
  ctx: RpcContext;
  replies: Array<{ id: number | null; result: unknown }>;
  errors: Array<{ id: number | null; message: string }>;
} {
  const replies: Array<{ id: number | null; result: unknown }> = [];
  const errors: Array<{ id: number | null; message: string }> = [];
  const io = {
    send: (id: number | null, result: unknown) => { replies.push({ id, result }); },
    sendError: (id: number | null, message: string) => { errors.push({ id, message }); },
    sendEvent: () => undefined,
  };
  const ctx = {
    io,
    record: { session: { messages } },
    params,
    id: 1,
    sessionId: "history-image-test",
    deps: {},
  } as unknown as RpcContext;
  return { ctx, replies, errors };
}

describe("history image refs", () => {
  test("大图只回 image_ref，get_message_image 能取回原图", async () => {
    const data = "A".repeat(20_000); // 15KB，超过 8KB 内联阈值
    const { ctx, replies, errors } = fakeContext([
      {
        role: "user",
        content: [
          { type: "text", text: "看图" },
          { type: "image", data, mimeType: "image/png" },
        ],
      },
    ], { limit: 10 });

    await rpcGetMessages(ctx);
    expect(errors).toHaveLength(0);
    const result = replies[0]!.result as { messages: Array<{ blocks: Array<Record<string, unknown>> }> };
    const image = result.messages[0]!.blocks.find((b) => b.type === "image")!;
    expect(image.data).toBeUndefined();
    expect(image.bytes).toBe(15_000);
    expect(image.image_ref).toEqual({ message: 0, block: 1 });

    const readCtx = fakeContext(ctx.record.session.messages as unknown[], { message: 0, block: 1 }).ctx;
    const readReplies: Array<{ result: unknown }> = [];
    readCtx.io.send = (_id, value) => { readReplies.push({ result: value }); };
    await rpcGetMessageImage(readCtx);
    expect((readReplies[0]!.result as { data: string }).data).toBe(data);
  });

  test("小图继续内联，不走额外请求", async () => {
    const data = "A".repeat(1_000);
    const { ctx, replies } = fakeContext([
      { role: "user", content: [{ type: "image", data, mimeType: "image/png" }] },
    ], { limit: 10 });
    await rpcGetMessages(ctx);
    const result = replies[0]!.result as { messages: Array<{ blocks: Array<Record<string, unknown>> }> };
    expect(result.messages[0]!.blocks[0]).toMatchObject({ type: "image", data, bytes: 750 });
  });

  test("越界 image_ref 明确报错", async () => {
    const { ctx, errors } = fakeContext([
      { role: "user", content: [{ type: "image", data: "A".repeat(20_000), mimeType: "image/png" }] },
    ], { message: 2, block: 0 });
    await rpcGetMessageImage(ctx);
    expect(errors[0]!.message).toContain("找不到消息图片");
  });
});
