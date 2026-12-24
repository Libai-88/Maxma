/**
 * worker-supervisor-client 单元测试：可达性翻转必须触发健康刷新回调，
 * 避免后端重启恢复后诊断面板停留在 starting/failed 陈旧状态。
 */
import { describe, expect, test } from "bun:test";

const { createWorkerPoolClient } = require("../electron/worker-supervisor-client.cjs");

function makeClient(routes) {
  let tokenCalls = 0;
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init?.method || "GET" });
    if (url.endsWith("/api/auth/token")) {
      tokenCalls += 1;
      return { ok: true, status: 200, json: async () => ({ token: `tok-${tokenCalls}` }) };
    }
    const key = `${init?.method || "GET"} ${new URL(url).pathname}`;
    const handler = routes[key];
    const out = typeof handler === "function" ? handler() : handler;
    return { ok: out.status < 400, status: out.status, json: async () => out.body };
  };
  let refreshCount = 0;
  const client = createWorkerPoolClient({
    portOf: () => 19999,
    fetchImpl,
    onRefresh: () => { refreshCount += 1; },
  });
  return { client, calls, getRefreshCount: () => refreshCount, getTokenCalls: () => tokenCalls };
}

const sampleWorkers = [
  { sessionId: "s1", pid: 1234, status: "ready", restartCount: 0 },
  { sessionId: "s2", pid: 1235, status: "ready", restartCount: 0 },
];

describe("worker-supervisor-client", () => {
  test("可达性 true→false→true 即使 worker 列表不变也触发 onRefresh 并恢复 ready", async () => {
    let reachable = true;
    const { client, getRefreshCount } = makeClient({
      "GET /api/supervisor/workers": () => reachable
        ? { status: 200, body: { workers: sampleWorkers } }
        : { status: 503, body: {} },
    });
    await client.poll();
    expect(client.snapshotHealth().status).toBe("ready");
    expect(getRefreshCount()).toBe(1);

    reachable = false;
    await client.poll();
    expect(client.snapshotHealth().status).toBe("starting");
    expect(getRefreshCount()).toBe(2);

    await client.poll();
    expect(getRefreshCount()).toBe(2);

    reachable = true;
    await client.poll();
    expect(client.snapshotHealth().status).toBe("ready");
    expect(getRefreshCount()).toBe(3);
  });

  test("401 自动刷新本机 token 重试，restartSession/stop 更新 worker 快照", async () => {
    let unauthorizedOnce = true;
    const { client, getTokenCalls } = makeClient({
      "GET /api/supervisor/workers": () => {
        if (unauthorizedOnce) { unauthorizedOnce = false; return { status: 401, body: {} }; }
        return { status: 200, body: { workers: sampleWorkers } };
      },
      "POST /api/supervisor/workers/restart": () => ({ status: 200, body: { workers: [sampleWorkers[0]] } }),
    });
    await client.poll();
    expect(getTokenCalls()).toBe(2);
    expect(client.snapshotHealth().status).toBe("ready");

    await client.controller.restartSession("s1");
    expect(client.getWorkers().map((w) => w.sessionId)).toEqual(["s1"]);
    await client.controller.stop();
    expect(client.getWorkers()).toHaveLength(1);
  });
});
