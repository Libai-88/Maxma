import { execFile } from "node:child_process";
import { promisify } from "node:util";

const runFile = promisify(execFile);
type EnvLike = Record<string, string | undefined>;

function firstHttpProxy(value: string | undefined, scheme = "https"): string | undefined {
  if (!value?.trim()) return undefined;
  const trimmed = value.trim();
  const entries = trimmed.includes("=")
    ? trimmed.split(";").map((part) => part.trim()).filter(Boolean)
    : [trimmed];
  const map = new Map<string, string>();
  for (const entry of entries) {
    const eq = entry.indexOf("=");
    if (eq > 0) map.set(entry.slice(0, eq).trim().toLowerCase(), entry.slice(eq + 1).trim());
    else map.set(scheme, entry);
  }
  const candidate = map.get(scheme) || map.get("https") || map.get("http") || (map.size === 1 ? [...map.values()][0] : "");
  if (!candidate || /^(socks|socks5|socks5h):\/\//i.test(candidate)) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) ? candidate : `http://${candidate}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.toString().replace(/\/$/, "");
  } catch {
    return undefined;
  }
}

function hostMatches(hostname: string, rule: string): boolean {
  const clean = rule.trim().toLowerCase().replace(/^\*\./, ".");
  if (!clean) return false;
  return clean.startsWith(".") ? hostname === clean.slice(1) || hostname.endsWith(clean) : hostname === clean || hostname.endsWith(`.${clean}`);
}

function isBypassed(target: URL, noProxy: string | undefined): boolean {
  if (!noProxy?.trim()) return false;
  return noProxy.split(",").some((raw) => {
    const rule = raw.trim();
    if (!rule) return false;
    if (rule === "*") return true;
    const host = rule.replace(/^https?:\/\//i, "").split(/[:/]/, 1)[0] ?? rule;
    return hostMatches(target.hostname.toLowerCase(), host);
  });
}

interface ProxyConfig {
  proxy?: string;
  bypass: string[];
}

let goodConfig: { at: number; config: ProxyConfig } | null = null;
let inflight: Promise<ProxyConfig> | null = null;

async function readWindowsProxyConfig(): Promise<ProxyConfig> {
  const { stdout } = await runFile("reg.exe", [
    "query",
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
  ], { encoding: "utf8", timeout: 3_000, windowsHide: true, maxBuffer: 64 * 1024 });
  const enable = String(stdout).match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i);
  if (!enable || Number.parseInt(enable[1]!, 16) !== 1) return { bypass: [] };
  const server = String(stdout).match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/)?.[1]?.trim();
  const overrides = String(stdout).match(/ProxyOverride\s+REG_SZ\s+([^\r\n]+)/)?.[1]
    ?.split(";").map((item) => item.trim()).filter((item) => item && item.toLowerCase() !== "<local>") ?? [];
  return { proxy: firstHttpProxy(server), bypass: overrides };
}

async function windowsProxyConfig(): Promise<ProxyConfig> {
  if (process.platform !== "win32") return { bypass: [] };
  // 成功解析的系统代理缓存 60s；读取失败时沿用上一次的已知可用配置，绝不把瞬时失败缓存成“无代理”。
  if (goodConfig && Date.now() - goodConfig.at < 60_000) return goodConfig.config;
  if (!inflight) {
    inflight = readWindowsProxyConfig()
      .then((config) => { goodConfig = { at: Date.now(), config }; return config; })
      .finally(() => { inflight = null; });
  }
  try {
    return await inflight;
  } catch {
    return goodConfig?.config ?? { bypass: [] };
  }
}

function envProxyConfig(env: EnvLike): ProxyConfig | null {
  const explicit = firstHttpProxy(env.MAXMA_RESEARCH_PROXY);
  const envProxy = explicit
    || firstHttpProxy(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy)
    || firstHttpProxy(env.ALL_PROXY || env.all_proxy);
  if (envProxy) return { proxy: envProxy, bypass: [] };
  // 显式给了 socks-only 或不可识别代理时不静默改走另一个端口，直接直连。
  if (env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy) return { bypass: [] };
  if (env.MAXMA_RESEARCH_PROXY) return { bypass: [] };
  return null;
}

async function resolveProxyAsync(target: string | URL, env: EnvLike): Promise<string | undefined> {
  const url = typeof target === "string" ? new URL(target) : target;
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  if (isBypassed(url, env.NO_PROXY || env.no_proxy)) return undefined;
  const fromEnv = envProxyConfig(env);
  const config = fromEnv ?? await windowsProxyConfig();
  if (config.bypass.some((rule) => hostMatches(url.hostname.toLowerCase(), rule))) return undefined;
  return config.proxy;
}

/** 同步解析（仅用于纯函数测试与显式 env 场景）；运行时网络请求统一走异步 researchFetch。 */
export function resolveResearchProxy(target: string | URL, env: EnvLike = process.env): string | undefined {
  const url = typeof target === "string" ? new URL(target) : target;
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  if (isBypassed(url, env.NO_PROXY || env.no_proxy)) return undefined;
  const config = envProxyConfig(env);
  if (!config) return undefined;
  if (config.bypass.some((rule) => hostMatches(url.hostname.toLowerCase(), rule))) return undefined;
  return config.proxy;
}

export function resetResearchProxyCacheForTests(): void {
  goodConfig = null;
  inflight = null;
}

/**
 * 与 fetch 同签名，自动补 Windows 系统代理且异步读取注册表，不阻塞工具执行。
 *
 * ⚠️ `fetch.preconnect` 不是所有平台都有（Bun 1.3.14 的 Linux 构建没有该属性，
 * macOS/Windows 有）。这里**不能**无条件 `.bind()`：模块加载期就会抛
 * `TypeError: undefined is not an object`，让整条 import 链（含 189 个后端用例）
 * 在 CI 上成片失败，看起来像"功能回归"。没有该属性时就不挂，按普通 fetch 用。
 */
export const researchFetch: typeof fetch = Object.assign(
  async function researchFetchImpl(input: Parameters<typeof fetch>[0], init?: RequestInit) {
    const rawUrl = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    const proxy = await resolveProxyAsync(rawUrl, process.env);
    if (process.env.MAXMA_DEBUG_RESEARCH_PROXY === "1") {
      console.info(`[research-proxy] host=${new URL(rawUrl).hostname} proxy=${proxy || "DIRECT"}`);
    }
    if (!proxy) return fetch(input, init);
    return fetch(input, { ...init, proxy } as RequestInit & { proxy: string });
  },
  // 条件挂载后 Object.assign 的返回类型是两个分支的并集，TS 无法直接证成
  // `typeof fetch`（`preconnect` 可选）；运行期语义与全局 fetch 一致，故断言。
  typeof fetch.preconnect === "function" ? { preconnect: fetch.preconnect.bind(fetch) } : {},
) as typeof fetch;
