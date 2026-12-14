/**
 * kernel/bridge/runtime-host.ts — 扩展命令的会话替换入口
 *
 * 从 kernel/bridge-pi.ts（902 行）按域搬出（R13 体量棘轮 D3）。逻辑逐字未改，
 * 只把 import 的相对根从 kernel/ 换成 bridge/；对外导出仍由 bridge-pi.ts 门面转出。
 */

import type { AgentSessionRuntime } from "@earendil-works/pi-coding-agent";

/**
 * M1：扩展命令可调用的会话替换入口。
 *
 * 真正的 teardown/create/rebind 全部交给 pi 官方 `AgentSessionRuntime`
 * （与 CLI 的 /new、/resume、/fork 同语义）。本类只负责记录“为什么替换”，
 * 供 bridge 在 rebind 时发 `session_replaced` 事件。
 */
export class MaxmaRuntimeHost {
  currentReason: "new" | "fork" | "resume" = "new";

  constructor(private readonly runtime: AgentSessionRuntime) {}

  async newSession(options?: Parameters<AgentSessionRuntime["newSession"]>[0]) {
    this.currentReason = "new";
    return this.runtime.newSession(options);
  }

  async fork(entryId: string, options?: Parameters<AgentSessionRuntime["fork"]>[1]) {
    this.currentReason = "fork";
    return this.runtime.fork(entryId, options);
  }

  async switchSession(sessionPath: string, options?: Parameters<AgentSessionRuntime["switchSession"]>[1]) {
    this.currentReason = "resume";
    return this.runtime.switchSession(sessionPath, options);
  }

  get session() {
    return this.runtime.session;
  }

  get cwd() {
    return this.runtime.cwd;
  }
}
