/**
 * routes/providers/url-policy.ts — base_url 校验（`_validate_provider_base_url` 直译）。
 *
 * 从 `routes/providers.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 独立成文件是因为它是一份独立的公共契约：`routes/hardware.ts` 直接 import
 * `validateProviderBaseUrl` 校验用户填的 base_url，与 provider CRUD 无关。
 *
 * 判据（逐分支直译 Python 版）：
 * - scheme 只允许 http/https，且必须有无空 hostname
 * - 禁止 userinfo（username/password）、query、fragment
 * - 端口必须在 1–65535
 * - 元数据地址黑名单（云厂商 IMDS）+ 0.0.0.0 + 组播 + IPv6 未指定/组播
 */

const ALLOWED_SCHEMES = new Set(["http", "https"]);
const BLOCKED_METADATA_HOSTS = new Set([
  "100.100.100.200",
  "169.254.169.254",
  "169.254.170.2",
  "fd00:ec2::254",
  "instance-data.ec2.internal",
  "metadata",
  "metadata.azure.com",
  "metadata.google.com",
  "metadata.google.internal",
]);

class InvalidProviderUrl extends Error {
  constructor() {
    super("base_url must be an absolute HTTP(S) URL");
  }
}

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6_RE = /^[0-9a-f:]+$/i;

function parseIp(host: string): { kind: "v4" | "v6"; octets?: number[] } | null {
  const v4 = IPV4_RE.exec(host);
  if (v4) {
    const octets = v4.slice(1, 5).map(Number);
    if (octets.every((n) => n <= 255)) return { kind: "v4", octets };
    return null;
  }
  if (host.includes(":") && IPV6_RE.test(host) && !host.includes("%")) {
    return { kind: "v6" };
  }
  return null;
}

function isMetadataHost(hostname: string): boolean {
  const host = hostname.replace(/\.+$/, "").toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(host)) return true;
  if (host.endsWith(".metadata.google.internal") || host.endsWith(".instance-data.ec2.internal")) return true;
  const ip = parseIp(host);
  if (ip === null) {
    // 十进制 IPv4 整数形式（部分 URL 客户端接受）
    if (/^\d+$/.test(host)) {
      try {
        const n = Number(host);
        if (Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff) {
          const dotted = `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
          return BLOCKED_METADATA_HOSTS.has(dotted);
        }
      } catch {
        return false;
      }
      return false;
    }
    return false;
  }
  return BLOCKED_METADATA_HOSTS.has(host);
}

export function validateProviderBaseUrl(baseUrl: unknown): string {
  if (typeof baseUrl !== "string" || !baseUrl) throw new InvalidProviderUrl();
  for (const ch of baseUrl) {
    const code = ch.codePointAt(0)!;
    if (/\s/.test(ch) || code < 0x20 || code === 0x7f) throw new InvalidProviderUrl();
  }
  if (baseUrl.includes("\\")) throw new InvalidProviderUrl();

  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new InvalidProviderUrl();
  }
  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
  const hostname = parsed.hostname; // 已小写、去方括号
  if (!ALLOWED_SCHEMES.has(scheme) || !hostname) throw new InvalidProviderUrl();
  if (parsed.username !== "" || parsed.password !== "") throw new InvalidProviderUrl();
  if (parsed.search !== "" || parsed.hash !== "") throw new InvalidProviderUrl();
  if (parsed.port !== "") {
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new InvalidProviderUrl();
  }
  // IDNA 校验（WHATWG URL 已做 punycode；非法域 new URL 已抛）
  if (isMetadataHost(hostname)) throw new InvalidProviderUrl();
  const ip = parseIp(hostname);
  if (ip?.kind === "v4" && ip.octets) {
    // parseIp 只在正则匹配出 4 段且每段 ≤255 时才返回 octets，
    // 但 noUncheckedIndexedAccess 下解构元素类型是 `number | undefined`。
    // 显式兜底而不是断言：万一将来 parseIp 放宽，这里会退化为"不判"，
    // 而不是把 undefined 当数字比较（那会静默放过组播地址）。
    const [a, b, c, d] = ip.octets;
    const unspecified = a === 0 && b === 0 && c === 0 && d === 0;
    const multicast =
      typeof a === "number" && a >= 224 && a <= 239;
    if (unspecified || multicast) throw new InvalidProviderUrl();
  } else if (ip?.kind === "v6") {
    const h = hostname.toLowerCase();
    if (h === "::" || h === "0:0:0:0:0:0:0:0") throw new InvalidProviderUrl();
    if (h.startsWith("ff")) throw new InvalidProviderUrl(); // 组播 ff00::/12
  }
  return baseUrl;
}
