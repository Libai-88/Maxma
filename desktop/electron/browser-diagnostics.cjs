/**
 * browser-diagnostics.cjs — 内置浏览器诊断的纯数据层。
 *
 * 网络请求采集、URL 脱敏和有界缓冲都在这里，和 Electron/CDP 解耦，
 * 可直接单测。只记录请求元数据，不保存请求头、Cookie、表单体或响应体。
 */

const MAX_NETWORK_ENTRIES = 200;
const MAX_URL_LENGTH = 500;
const SENSITIVE_QUERY_KEY = /^(access_token|refresh_token|id_token|token|auth|authorization|api_key|apikey|key|secret|password|passwd|pwd|signature|sig|code|session|sessionid|jwt|credential)$/i;

function truncate(value, limit) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function redactUrl(raw, limit = MAX_URL_LENGTH) {
  const value = String(raw ?? "");
  try {
    const parsed = new URL(value);
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEY.test(key)) parsed.searchParams.set(key, "REDACTED");
    }
    parsed.hash = "";
    return truncate(parsed.toString(), limit);
  } catch {
    return truncate(value.split("#")[0], limit);
  }
}

function createNetworkCollector({ maxEntries = MAX_NETWORK_ENTRIES, now = () => Date.now() } = {}) {
  let entries = [];
  const byRequestId = new Map();
  const pending = new Set();
  let lastActivityAt = 0;
  let sequence = 0;

  function touch() {
    lastActivityAt = now();
  }

  function prune() {
    while (entries.length > maxEntries) {
      const removed = entries.shift();
      if (removed && byRequestId.get(removed.requestId) === removed) byRequestId.delete(removed.requestId);
    }
  }

  function ensureEntry(requestId) {
    let entry = byRequestId.get(requestId);
    if (entry) return entry;
    entry = {
      id: `net-${++sequence}`,
      requestId,
      method: "GET",
      url: "",
      startedAt: now(),
      startedTimestamp: null,
      status: null,
      statusText: "",
      mimeType: "",
      type: "",
      fromCache: false,
      fromServiceWorker: false,
      durationMs: null,
      size: null,
      failed: false,
      error: "",
      blockedReason: "",
    };
    entries.push(entry);
    byRequestId.set(requestId, entry);
    prune();
    return entry;
  }

  function onRequest(params) {
    const requestId = typeof params?.requestId === "string" ? params.requestId : "";
    if (!requestId) return;
    touch();
    const request = params?.request || {};
    const method = truncate(String(request.method || "GET").toUpperCase(), 16);
    const url = redactUrl(request.url);
    if (params?.redirectResponse && byRequestId.has(requestId)) {
      const previous = byRequestId.get(requestId);
      if (!previous.status) previous.status = Number(params.redirectResponse.status) || null;
      if (!previous.statusText) previous.statusText = truncate(params.redirectResponse.statusText || "", 80);
      previous.durationMs = typeof params.timestamp === "number" && Number.isFinite(previous.startedTimestamp)
        ? Math.max(0, Math.round((params.timestamp - previous.startedTimestamp) * 1000))
        : previous.durationMs;
    }
    const entry = {
      id: `net-${++sequence}`,
      requestId,
      method,
      url,
      startedAt: now(),
      startedTimestamp: typeof params?.timestamp === "number" && Number.isFinite(params.timestamp) ? params.timestamp : null,
      status: null,
      statusText: "",
      mimeType: "",
      type: truncate(params?.type || "", 24),
      fromCache: false,
      fromServiceWorker: false,
      durationMs: null,
      size: null,
      failed: false,
      error: "",
      blockedReason: "",
    };
    entries.push(entry);
    byRequestId.set(requestId, entry);
    pending.add(requestId);
    prune();
  }

  function onResponse(params) {
    const requestId = typeof params?.requestId === "string" ? params.requestId : "";
    if (!requestId) return;
    touch();
    const entry = ensureEntry(requestId);
    const response = params?.response || {};
    entry.status = Number(response.status) || null;
    entry.statusText = truncate(response.statusText || "", 80);
    entry.mimeType = truncate(response.mimeType || "", 80);
    entry.type = truncate(params?.type || entry.type || "", 24);
    entry.fromCache = response.fromDiskCache === true || params?.fromDiskCache === true;
    entry.fromServiceWorker = response.fromServiceWorker === true;
  }

  function onFinished(params) {
    const requestId = typeof params?.requestId === "string" ? params.requestId : "";
    if (!requestId) return;
    touch();
    pending.delete(requestId);
    const entry = byRequestId.get(requestId);
    if (!entry) return;
    if (typeof params.timestamp === "number" && typeof entry.startedTimestamp === "number") {
      entry.durationMs = Math.max(0, Math.round((params.timestamp - entry.startedTimestamp) * 1000));
    }
    if (typeof params.encodedDataLength === "number" && Number.isFinite(params.encodedDataLength)) {
      entry.size = Math.max(0, Math.round(params.encodedDataLength));
    }
  }

  function onFailed(params) {
    const requestId = typeof params?.requestId === "string" ? params.requestId : "";
    if (!requestId) return;
    touch();
    pending.delete(requestId);
    const entry = ensureEntry(requestId);
    entry.failed = true;
    entry.error = truncate(params?.errorText || "请求失败", 200);
    entry.blockedReason = truncate(params?.blockedReason || "", 80);
    if (typeof params.timestamp === "number" && typeof entry.startedTimestamp === "number") {
      entry.durationMs = Math.max(0, Math.round((params.timestamp - entry.startedTimestamp) * 1000));
    }
  }

  function recordDocument(params = {}) {
    const rawUrl = typeof params?.url === "string" ? params.url : "";
    if (!rawUrl || !/^https?:/i.test(rawUrl)) return;
    const url = redactUrl(rawUrl);
    const existing = [...entries].reverse().find((entry) => entry.type === "Document" && entry.url === url);
    const status = Number(params?.status);
    if (existing) {
      if (!existing.status && Number.isFinite(status) && status > 0) existing.status = status;
      if (params?.statusText && !existing.statusText) existing.statusText = truncate(params.statusText, 80);
      return;
    }
    const entry = {
      id: `net-${++sequence}`,
      method: "GET",
      url,
      startedAt: now(),
      status: Number.isFinite(status) && status > 0 ? status : null,
      statusText: truncate(params?.statusText || "", 80),
      mimeType: "text/html",
      type: "Document",
      fromCache: false,
      fromServiceWorker: false,
      durationMs: null,
      size: null,
      failed: false,
      error: "",
      blockedReason: "",
    };
    entries.push(entry);
    prune();
  }

  function onEvent(method, params) {
    if (method === "Network.requestWillBeSent") onRequest(params);
    else if (method === "Network.responseReceived") onResponse(params);
    else if (method === "Network.loadingFinished") onFinished(params);
    else if (method === "Network.loadingFailed") onFailed(params);
  }

  function snapshot({ clear = false } = {}) {
    if (clear) {
      entries = [];
      byRequestId.clear();
    }
    return {
      requests: entries.map((entry) => {
        const { startedTimestamp, requestId, ...visible } = entry;
        void startedTimestamp;
        void requestId;
        return visible;
      }),
      pending: pending.size,
    };
  }

  function isIdle(idleMs) {
    if (pending.size > 0) return false;
    return lastActivityAt === 0 || now() - lastActivityAt >= idleMs;
  }

  function clear() {
    entries = [];
    byRequestId.clear();
  }

  return {
    onEvent,
    recordDocument,
    snapshot,
    isIdle,
    clear,
    pendingCount: () => pending.size,
    lastActivityAt: () => lastActivityAt,
  };
}

module.exports = {
  createNetworkCollector,
  redactUrl,
  MAX_NETWORK_ENTRIES,
  MAX_URL_LENGTH,
};
