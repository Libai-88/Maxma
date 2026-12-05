/**
 * middleware/loopback.ts — 本机来源判定（唯一实现）。
 *
 * 不信任 `x-forwarded-for`：那是可伪造的 header。只认 Bun 套接字的对端地址。
 * 六个路由（audit-log / code-index / doc-index / git / security / workspace）
 * 曾各抄一份，任何一处改判定都容易漏改其余五处。
 */
import type { Context } from "hono";

interface BunServerLike {
  requestIP?: (req: Request) => { address?: string } | null;
}

const LOOPBACK_ADDRESSES: Record<string, true> = {
  "127.0.0.1": true,
  "::1": true,
  "::ffff:127.0.0.1": true,
  localhost: true,
};

export function requestIsLoopback(c: Context): boolean {
  const server = (c.env as { server?: BunServerLike } | undefined)?.server;
  const address = server?.requestIP?.(c.req.raw)?.address;
  return Boolean(address && LOOPBACK_ADDRESSES[address]);
}
