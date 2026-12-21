/**
 * middleware/rate-limit.ts — IP 令牌桶限流（api/middleware/rate_limit.py 的 Bun 直译）。
 *
 * 参数与 Python 版一致：capacity=30（突发上限）、refill_rate=2.0/s；
 * 本地回环地址豁免（与 Python 版 EXEMPT 集合同义）；超限返回 429 + RATE_LIMITED 结构。
 */

import type { Context, Next } from "hono";

export interface Bucket {
  tokens: number;
  lastRefill: number;
}

const EXEMPT_IPS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"]);

/**
 * 桶表是无界的，但 IP 取自可伪造的 `x-forwarded-for`：外部可以无限刷出新桶，
 * 把内存吃满。清扫策略：空闲超过 60s 的桶可直接删（此时 token 已自然回满），
 * 总量超过上限时按最近补充时间淘汰最旧的一半。
 */
const MAX_BUCKETS = 10_000;
const BUCKET_IDLE_SEC = 60;
const PRUNE_EVERY = 256;

/** `Bun.serve` 的 server 对象里我们唯一需要的那一小块（避免把 Bun 类型拉进中间件签名）。 */
type BunServerLike = { requestIP?: (req: Request) => { address?: string } | null };

export interface RateLimitOptions {
  capacity?: number;
  refillRate?: number;
  /** 测试可注入时间源 */
  now?: () => number;
}

function normalizeIp(value: string): string {
  return value.trim().replace(/^::ffff:/i, "");
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    out = (out * 256) + n;
  }
  return out >>> 0;
}

function matchesTrustedProxy(address: string, trusted: readonly string[]): boolean {
  const ip = normalizeIp(address);
  for (const entry of trusted) {
    const [rawBase, rawBits] = entry.split("/");
    const base = normalizeIp(rawBase ?? "");
    if (!renderableIp(base)) continue;
    if (rawBits === undefined) {
      if (ip === base) return true;
      continue;
    }
    const bits = Number(rawBits);
    if (!Number.isInteger(bits) || bits < 0 || bits > 32) continue;
    const a = ipv4ToInt(ip);
    const b = ipv4ToInt(base);
    if (a === null || b === null) continue;
    if (bits === 0) return true;
    const mask = bits === 32 ? 0xffffffff : (~((1 << (32 - bits)) - 1)) >>> 0;
    if ((a & mask) === (b & mask)) return true;
  }
  return false;
}

function renderableIp(value: string): boolean {
  return value === "localhost" || ipv4ToInt(value) !== null || value.includes(":");
}

function trustedProxiesFromEnv(): string[] {
  return (process.env.MAXMA_TRUSTED_PROXIES ?? "")
    .split(",")
    .map((item) => normalizeIp(item))
    .filter((item) => item.length > 0);
}

export function clientIpOf(c: Context): string {
  const server = (c.env as { server?: BunServerLike } | undefined)?.server;
  const address = normalizeIp(server?.requestIP?.(c.req.raw)?.address ?? "");
  // 默认只信套接字对端地址：X-Forwarded-For 可被任意调用方伪造，
  // 不能让它把请求伪装成 127.0.0.1 而绕过限流。只有显式配置可信代理时才读取代理头。
  const trusted = trustedProxiesFromEnv();
  if (address && trusted.length > 0 && matchesTrustedProxy(address, trusted)) {
    const forwarded = c.req.header("x-forwarded-for");
    if (forwarded) {
      const chain = forwarded.split(",").map(normalizeIp).filter(Boolean);
      for (let i = chain.length - 1; i >= 0; i -= 1) {
        if (!matchesTrustedProxy(chain[i]!, trusted)) return chain[i]!;
      }
      if (chain.length > 0) return chain[chain.length - 1]!;
    }
    const real = c.req.header("x-real-ip");
    if (real?.trim()) return normalizeIp(real);
  }
  return address || "unknown";
}

/**
 * 清扫桶表（纯函数，测试可直接调用）：空闲超时的桶直接删，
 * 总量超上限时按最近补充时间淘汰最旧的一半。
 */
export function pruneBuckets(
  buckets: Map<string, Bucket>,
  t: number,
  idleSec: number = BUCKET_IDLE_SEC,
  maxBuckets: number = MAX_BUCKETS,
): void {
  for (const [ip, bucket] of buckets) {
    if (t - bucket.lastRefill > idleSec) buckets.delete(ip);
  }
  if (buckets.size <= maxBuckets) return;
  const oldest = [...buckets.entries()].sort((a, b) => a[1].lastRefill - b[1].lastRefill);
  const drop = Math.ceil((buckets.size - maxBuckets) / 2);
  for (let i = 0; i < drop && i < oldest.length; i += 1) buckets.delete(oldest[i]![0]);
}

export function createRateLimitMiddleware(options: RateLimitOptions = {}) {
  const capacity = Math.max(1, options.capacity ?? 30);
  const refillRate = Math.max(0.1, options.refillRate ?? 2.0);
  const now = options.now ?? (() => Date.now() / 1000);
  const buckets = new Map<string, Bucket>();
  let takeCount = 0;

  function prune(t: number): void {
    pruneBuckets(buckets, t);
  }

  function take(ip: string): boolean {
    const t = now();
    if (++takeCount % PRUNE_EVERY === 0) prune(t);
    let bucket = buckets.get(ip);
    if (!bucket) {
      bucket = { tokens: capacity, lastRefill: t };
      buckets.set(ip, bucket);
    } else {
      const elapsed = t - bucket.lastRefill;
      if (elapsed > 0) {
        bucket.tokens = Math.min(capacity, bucket.tokens + elapsed * refillRate);
        bucket.lastRefill = t;
      }
    }
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return true;
    }
    return false;
  }

  return async function rateLimitMiddleware(c: Context, next: Next) {
    const ip = clientIpOf(c);
    if (EXEMPT_IPS.has(ip)) return await next();
    if (!take(ip)) {
      return c.json(
        {
          error: {
            code: "RATE_LIMITED",
            message: "请求过于频繁，请稍后再试",
          },
        },
        429,
      );
    }
    return await next();
  };
}
