/**
 * 限流桶表必须带淘汰：`x-forwarded-for` 可伪造，无界 Map 会被外部撑爆内存。
 * 本用例覆盖纯函数 pruneBuckets，避免依赖真实请求时间。
 */
import { describe, expect, test } from "bun:test";

import { pruneBuckets } from "../src/middleware/rate-limit";
import type { Bucket } from "../src/middleware/rate-limit";

describe("pruneBuckets", () => {
  test("空闲超时的桶被移除", () => {
    const buckets = new Map<string, Bucket>([
      ["a", { tokens: 30, lastRefill: 1000 }],
      ["b", { tokens: 29, lastRefill: 1000 }],
    ]);
    pruneBuckets(buckets, 1000 + 61, 60, 100);
    expect(buckets.has("a")).toBe(false);
    expect(buckets.has("b")).toBe(false);
  });

  test("未超时与刚补充的桶保留", () => {
    const buckets = new Map<string, Bucket>([
      ["a", { tokens: 30, lastRefill: 1000 }],
      ["b", { tokens: 20, lastRefill: 1059 }], // 未超时
      ["c", { tokens: 30, lastRefill: 1001 }],
    ]);
    pruneBuckets(buckets, 1062, 60, 100);
    expect([...buckets.keys()].sort()).toEqual(["b"]);
  });

  test("总量超上限时按最旧淘汰到上限附近", () => {
    const buckets = new Map<string, Bucket>();
    const count = 10_020;
    for (let i = 0; i < count; i += 1) buckets.set(`ip-${i}`, { tokens: 30, lastRefill: i });
    for (let round = 0; round < 8; round += 1) pruneBuckets(buckets, 0, 60, 10_000);
    expect(buckets.size).toBeLessThanOrEqual(10_000);
    // 淘汰的是最旧的（lastRefill 最小）
    expect(buckets.has("ip-0")).toBe(false);
    expect(buckets.has("ip-10019")).toBe(true);
  });

  test("重复调用单调收敛到上限", () => {
    const buckets = new Map<string, Bucket>();
    for (let i = 0; i < 30_000; i += 1) buckets.set(`ip-${i}`, { tokens: 30, lastRefill: i });
    for (let round = 0; round < 64; round += 1) pruneBuckets(buckets, 0, 60, 10_000);
    expect(buckets.size).toBeLessThanOrEqual(10_000);
  });
});
