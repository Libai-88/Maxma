/**
 * routes/activity.ts — Activity Hub REST + SSE（api/routes/activity.py 的
 * Bun 直译，阶段二 2.3b）。
 *
 * 端点：
 * - GET    /api/activity/recent  最近活动记录
 * - GET    /api/activity/stats   统计信息
 * - DELETE /api/activity         清空缓冲区
 * - GET    /api/activity/stream  SSE 流式推送
 *
 * SSE 实现差异：Python 版每 1s 轮询 deque（游标=时间戳）；Bun 单线程下改用
 * activity-hub.subscribe() 事件即时推送，游标语义保持（连接后只收新事件，
 * last_ts 初始化为当前时刻）。
 */

import { Hono } from "hono";

import { clearActivityHistory, getActivityHub, readActivityHistory, type ActivityRecord } from "../activity-hub";

function sseFrame(record: ActivityRecord): string {
  return `event: activity\ndata: ${JSON.stringify(record)}\n\n`;
}

export function createActivityRoutes(): Hono {
  const app = new Hono();

  app.get("/api/activity/recent", (c) => {
    const limitRaw = c.req.query("limit");
    const limit = limitRaw !== undefined ? Number(limitRaw) : 100;
    const category = c.req.query("category") || undefined;
    const records = getActivityHub().recent(Number.isFinite(limit) ? limit : 100, category);
    return c.json({ records, total: records.length });
  });

  app.get("/api/activity/stats", (c) => {
    return c.json(getActivityHub().stats());
  });

  // 历史活动：内存缓冲只有 1000 条且重启即失，更早的记录从数据库读。
  // before 是游标（上一页最早一条的 timestamp），用于「加载更早」。
  app.get("/api/activity/history", (c) => {
    const limitRaw = Number(c.req.query("limit"));
    const beforeRaw = Number(c.req.query("before"));
    const result = readActivityHistory({
      ...(Number.isFinite(limitRaw) ? { limit: limitRaw } : {}),
      ...(Number.isFinite(beforeRaw) && beforeRaw > 0 ? { before: beforeRaw } : {}),
      ...(c.req.query("category") ? { category: c.req.query("category")! } : {}),
      ...(c.req.query("session_id") ? { sessionId: c.req.query("session_id")! } : {}),
      ...(c.req.query("level") ? { level: c.req.query("level")! } : {}),
    });
    return c.json(result);
  });

  app.delete("/api/activity", (c) => {
    const count = getActivityHub().clear();
    // 用户点「清空」就是要清干净：只清内存会让刷新后历史又冒出来。
    const result = clearActivityHistory();
    if (result.error) {
      // 内存已清、库没清：必须如实告知，否则用户以为清干净了，刷新后记录回来。
      return c.json(
        { cleared: count, purged: result.purged, detail: `清空历史失败：${result.error}` },
        500,
      );
    }
    return c.json({ cleared: count, purged: result.purged });
  });

  app.get("/api/activity/stream", (c) => {
    const encoder = new TextEncoder();
    let unsubscribe: (() => void) | null = null;
    let heartbeat: ReturnType<typeof setInterval> | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // 立刻发出首字节：根据 SSE 规范这是注释帧（前端忽略 ':' 行）。Bun 只在
        // 首个 body 字节到达时 flush 响应头；此前要等 15s 心跳，正好与客户端
        // 15s 连接超时撞车 → fetch 被判失败 → 活动页永远「离线→轮询」。
        controller.enqueue(encoder.encode(": connected\n\n"));
        unsubscribe = getActivityHub().subscribe((record) => {
          try {
            controller.enqueue(encoder.encode(sseFrame(record)));
          } catch {
            // 客户端已断开
          }
        });
        // 心跳注释行（与 SSE 规范兼容，防代理缓冲断连；前端忽略 ':' 开头行）。
        // STABILITY-011：enqueue 失败即自愈——消费者异常关闭未必触发 cancel，
        // 心跳失败的瞬间就清订阅与定时器，不等流被 GC。
        heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(": keepalive\n\n"));
          } catch {
            if (unsubscribe) {
              unsubscribe();
              unsubscribe = null;
            }
            if (heartbeat) {
              clearInterval(heartbeat);
              heartbeat = null;
            }
          }
        }, 15_000);
        if (typeof heartbeat.unref === "function") heartbeat.unref();
      },
      cancel() {
        if (unsubscribe) unsubscribe();
        if (heartbeat) clearInterval(heartbeat);
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  });

  return app;
}
