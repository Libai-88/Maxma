import { remoteAccessEnabled } from "./remote-auth";

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"]);
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function peerIsLoopbackAddress(address: string | undefined | null): boolean {
  return Boolean(address && LOOPBACK_ADDRESSES.has(address));
}

export function allowedPublicHosts(): string[] {
  return (process.env.MAXMA_ALLOWED_PUBLIC_HOSTS ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export function hostAllowedForRemote(hostHeader: string | null | undefined, allowedHosts = allowedPublicHosts()): boolean {
  const raw = (hostHeader ?? "").trim().toLowerCase();
  if (!raw) return false;
  let hostname = raw;
  try {
    hostname = new URL(`http://${raw}`).hostname.toLowerCase();
  } catch { /* 用原始字符串比较 */ }
  // 非回环来源伪造 localhost / 127.0.0.1 头一律不允许，除非白名单显式写了该回环名（默认白名单也不含回环名）。
  if (LOOPBACK_HOSTNAMES.has(raw) || LOOPBACK_HOSTNAMES.has(hostname)) {
    return allowedHosts.some((entry) => entry === raw || entry === hostname);
  }
  return allowedHosts.some((entry) => entry === raw || entry === hostname);
}

export type AdmissionDecision =
  | { ok: true; kind: "local" | "remote" }
  | { ok: false; status: 403; code: string; message: string };

/** 来源与 Host 准入：loopback 直连照旧 local；非回环必须 remoteEnabled 且 Host 命中显式白名单。 */
export function evaluateAdmissionEnvelope(
  peerAddress: string | undefined,
  hostHeader: string | null | undefined,
  options: { remoteEnabled?: boolean; allowedHosts?: string[] } = {},
): AdmissionDecision {
  if (peerIsLoopbackAddress(peerAddress) || !peerAddress) return { ok: true, kind: "local" };
  const enabled = options.remoteEnabled ?? remoteAccessEnabled();
  if (!enabled) return { ok: false, status: 403, code: "LOOPBACK_ONLY", message: "仅允许本机调用" };
  const hosts = options.allowedHosts ?? allowedPublicHosts();
  if (!hostAllowedForRemote(hostHeader, hosts)) {
    return { ok: false, status: 403, code: "HOST_NOT_ALLOWED", message: "Host 不在允许的公网主机列表内" };
  }
  return { ok: true, kind: "remote" };
}
