/**
 * worker-supervisor-client.cjs — Electron Supervisor 对接后端真实会话 Worker 池的 loopback 客户端。
 *
 * 仅在 MAXMA_SESSION_WORKER_MODE=process 时启用：Worker 子进程由后端 SessionWorkerRunner 按需创建，
 * Electron Supervisor 通过回环 HTTP 读取真实 pid/status/restartCount 明细并下发重启指令，
 * 不再把 worker 状态镜像为 backend 进程。
 */

function createWorkerPoolClient({ portOf, fetchImpl, onRefresh, log }) {
  const doFetch = fetchImpl || globalThis.fetch;
  let tokenCache = null;
  let snapshot = { at: 0, workers: [], mode: "process", reachable: false, unreachableSince: null };
  let inflight = null;

  const baseUrl = () => `http://127.0.0.1:${portOf()}`;

  async function token(forceRefresh = false) {
    if (tokenCache && !forceRefresh) return tokenCache;
    const res = await doFetch(`${baseUrl()}/api/auth/token`);
    if (!res.ok) throw new Error(`获取本机 token 失败：HTTP ${res.status}`);
    const body = await res.json();
    tokenCache = body && body.token ? String(body.token) : null;
    return tokenCache;
  }

  async function apiGet(path) {
    const t = await token();
    const res = await doFetch(`${baseUrl()}${path}`, { headers: t ? { "X-Maxma-Token": t } : {} });
    if (res.status === 401) {
      const t2 = await token(true);
      return doFetch(`${baseUrl()}${path}`, { headers: t2 ? { "X-Maxma-Token": t2 } : {} });
    }
    return res;
  }

  async function apiPost(path, payload) {
    const t = await token();
    return doFetch(`${baseUrl()}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(t ? { "X-Maxma-Token": t } : {}) },
      body: JSON.stringify(payload || {}),
    });
  }

  function acceptWorkers(workers, reachable = true) {
    const prevReachable = snapshot.reachable;
    const prevSignature = JSON.stringify(snapshot.workers.map((w) => [w.sessionId, w.pid, w.status, w.restartCount]));
    const nextWorkers = Array.isArray(workers) ? workers : [];
    const nextSignature = JSON.stringify(nextWorkers.map((w) => [w.sessionId, w.pid, w.status, w.restartCount]));
    snapshot = { at: Date.now(), workers: nextWorkers, mode: "process", reachable, unreachableSince: reachable ? null : (snapshot.unreachableSince ?? Date.now()) };
    if ((prevReachable !== reachable || prevSignature !== nextSignature) && typeof onRefresh === "function") {
      try { onRefresh(); } catch { /* UI 回调异常忽略 */ }
    }
    return snapshot;
  }

  async function poll() {
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const res = await apiGet("/api/supervisor/workers");
        if (!res.ok) { acceptWorkers(snapshot.workers, false); return snapshot; }
        const body = await res.json();
        return acceptWorkers(body.workers, true);
      } catch (err) {
        acceptWorkers(snapshot.workers, false);
        if (log) log(`[supervisor] worker pool poll failed: ${err instanceof Error ? err.message : String(err)}\n`);
        return snapshot;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  function snapshotHealth() {
    const workers = snapshot.workers;
    const firstPid = workers.length ? workers[0].pid : undefined;
    // 后端重启期间 Worker 池暂时不可达属于过渡状态（backend 重启后自动恢复），
    // 持续不可达超过 15s 才判 failed；读取快照时若缓存过旧触发一次非阻塞刷新。
    if (!snapshot.reachable && Date.now() - snapshot.at > 1000) void poll();
    const status = snapshot.reachable ? "ready"
      : (snapshot.unreachableSince && Date.now() - snapshot.unreachableSince < 15_000 ? "starting" : "failed");
    return {
      status,
      ...(firstPid !== undefined ? { pid: firstPid } : { pid: undefined }),
      restartCount: workers.reduce((sum, item) => sum + (Number(item.restartCount) || 0), 0),
      mode: "process",
      workers,
    };
  }

  const controller = {
    start: async () => {
      await poll();
      const first = snapshot.workers[0];
      return { pid: first ? first.pid : undefined };
    },
    stop: async () => {
      const res = await apiPost("/api/supervisor/workers/restart", {});
      if (res.ok) {
        const body = await res.json();
        acceptWorkers(body.workers || []);
      }
    },
    restartSession: async (sessionId) => {
      const res = await apiPost("/api/supervisor/workers/restart", { sessionId });
      if (!res.ok) throw new Error(`重启会话 Worker 失败：HTTP ${res.status}`);
      const body = await res.json();
      acceptWorkers(body.workers || snapshot.workers);
      return { ok: true, sessionId };
    },
  };

  return { poll, controller, snapshotHealth, getWorkers: () => snapshot.workers };
}

module.exports = { createWorkerPoolClient };
