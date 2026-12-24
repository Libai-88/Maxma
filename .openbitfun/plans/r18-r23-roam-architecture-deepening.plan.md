---
name: R18-R23 Roam 深度借鉴架构演进计划
overview: 在 R11–R17 已收敛的运行时、对象与插件骨架之上，围绕进程隔离、性能基准、插件契约边界、活对象上下文、上下文自检索与远程准入六个方向深化对 Roam 核心机制的借鉴，并给出接口、迁移开关、回滚路径、预算棘轮与可验证证据规则。
---

# R18-R23 Roam 深度借鉴架构演进计划

## 文档定位与使用规则

本文件是 R18–R23 的设计基线与进度台账。方案主体（目标、接口、迁移策略、验收阈值、预算上限）一经确认即保持稳定；推进过程中只更新状态字段、勾选有证据的复选框、登记预算审批与证据、追加变更记录。

- 前置基线：R11–R16（统一 Runtime、对象图索引、材料优先研究、能力注册表、工作台运行态、插件与 Supervisor）与 R17（统一运行时入口 `RuntimeCommandEntry`）已完成并通过全量闸门、真实 Electron 与打包安装包实测。
- 借鉴对象：Pi `apps/roam` 的 `bench/` 与 `mutate.ts`（可度量与变异测试文化）、`runner`（每会话独立 Worker 进程）、`/v1` 导出边界与 `plugin new/check/apply` 及 `testPlugin/testServer`（插件契约与工具链）、`things` World（活对象与视图上下文）、`context`/`docs`（Agent 上下文自检索）、`public-address`/`auth` 与本地 socket 准入（远程准入模型）。

**状态枚举：**

- `未开始`：尚未进入实现。
- `进行中`：实现或迁移已启动，阶段验收未全部通过。
- `阻塞`：存在未解决的外部依赖、决策或安全/兼容性阻断。
- `待验收`：实现完成，待全量闸门或真实面板/安装包验收。
- `已完成`：验收标准全部满足、证据已登记到本文件对应阶段。
- `延期`：阶段范围或排期经用户明确确认调整。

**进度与追溯规则：**

1. 复选框只代表可验证结果；未附测试命令、样本标识（`sessionId`/`runId`/`objectId`/pid）或回执证据不得勾选 `[x]`。
2. 每个阶段验收前必须通过：对应单测、三端 `tsc`、官方全量闸门 `bash scripts/verify-all-gates.sh`（含 CORE 覆盖率 ≥65%、ESLint、全部 UI 守卫、token/类型/体量棘轮）；涉及运行行为、进程拓扑、安全准入的阶段还必须通过真实 Electron 面板验收，并打包正式 ZIP 在全新解压目录直跑 `MaxmaHere.exe` 复验核心链路。
3. 阶段完成前不删除兼容期旧链路；回滚开关必须在 `shadow` 或回退模式下有真实测试覆盖，不能只在文档里声明。
4. 新增 `bun-sidecar/src/kernel/` 模块必须在 `scripts/check-core-coverage.sh` 中归类到 `CORE`（实测 ≥65%）或 `DEBT`（写下不低于实测的下限），不得留作免检模块。
5. 新增或超过 800 行的源码文件必须遵守 `scripts/check-file-size-budget.mjs` 体量棘轮：新文件 ≤800 行，基线内存量文件行数只降不升。

## 总体架构目标与非目标

### 目标拓扑（最终默认态，均保留一键回滚开关）

```text
Maxma Desktop（Electron）
  ├── Supervisor（管理真实独立进程：Backend + Session Worker 进程池 + Browser Bridge）
  │     ├── Session Worker 1 ── 独立 bun 子进程（会话 A 引擎 AgentSession + 工具执行 + broker 代理）
  │     ├── Session Worker 2 ── 独立 bun 子进程（会话 B，进程互不可达，空闲自动回收）
  │     └── ...
  ├── Backend（后端事实源与控制面）
  │     ├── WorkerRunner / SessionWorkerClient（按 sessionId 路由 RPC、转发 broker 命令与审批应答）
  │     ├── RuntimeCommandEntry（R17 统一入口，底层传输自动切换 in-process / worker RPC）
  │     ├── 对象图（docs/materials 与对象索引同事务一致，对象图 `on` 为主读源）
  │     └── 远程准入层（配对码 → 哈希存储设备令牌 + scope + Host 白名单 + 审计）
  └── 插件边界（只允许 `@maxma` v1 SDK 契约导入 + 目录权限校验 + 插件级 secrets + CLI 脚手架/测试包）
```

### 非目标（本计划明确不做）

- 不引入多人公网协作权限体系（邀请、群组、企业策略）与通用 CRDT 引擎；R21 只实现单机与受信任远程会话内的「活动对象与选中态上下文共享」。
- 不开放任意远程 npm/git 插件自动热安装；插件热重载仅限本地受信任目录插件，核心底座（base）改动一律标记需重启。
- 不默认开启公网监听：R23 交付后 `MAXMA_REMOTE_ACCESS` 默认仍为 `off`，非回环访问必须显式开启并完成配对准入。
- 不借「加工具、加提示词」换取自主性：全程不突破既有 token 预算棘轮（见全局预算基线表）。

## 全局基线与预算棘轮（立项实测值）

| 预算项 | 当前基线（实测通过值） | 全阶段硬约束 | 核验脚本 |
|---|---:|---|---|
| 默认工具数 `tool.count` | 10 | ≤10（只准降不准涨） | `node scripts/check-token-budget.mjs` |
| 默认工具描述总字符 `tool.totalChars` | 4,939 | ≤4,939 | 同上 |
| deferred 工具总字符 `deferredChars` | 11,226 | ≤11,226（扩展参数说明须在内部压缩腾挪） | 同上 |
| 单 deferred 最大字符 `deferredMaxToolChars` | 968 | ≤968 | 同上 |
| 单工具最大字符 / 最大描述字符 | 901 / 167 | ≤901 / ≤167 | 同上 |
| 系统提示词字符 `systemPrompt.chars` | 4,700 | ≤4,700 | 同上 |
| 类型债（Sidecar / Backend `tsc`） | 0 / 0 | 0 / 0 | `node scripts/check-type-budget.mjs` |
| 文件体量棘轮（>800 行基线） | 1 个基线文件未超线 | 不新增超线文件 | `node scripts/check-file-size-budget.mjs` |
| CORE 行覆盖率门槛 | 56 项全部 ≥65% | ≥65%，新 kernel 模块必须分类 | `bash scripts/verify-all-gates.sh` |
| 单测基线（全量 0 fail） | Sidecar 706 / Backend 806 / Desktop 21 / Web 722 | 全量 0 fail，新增功能配套新测试 | 同上 |

## 总进度看板

| 阶段 | 主题 | Roam 对照 | 状态 | 依赖 | 完成度 | 目标完成日期 | 负责人 | 验收证据摘要 |
|---|---|---|---|---|---:|---|---|---|
| R18 | 性能基准 A/B 与变异测试基线 | `bench/`、`bench:compare`、`mutate.ts` | 已完成 | 无（基于 R17） | 100% | 2026-12-24 | OpenBitFun | 三次 inprocess 基准 exit 0 且阈值通过（基线 `baseline.local-r18.json`）；自检 +15% exit 1 / +5% exit 0；变异下限 45.8%/70%/56.7% 锁定；详见「证据记录」与 `dev_docs/r18-r23-acceptance-evidence.md` |
| R19 | 会话级 Worker 独立进程隔离 | `runner` 插件、`session workers` 生命周期 | 进行中 | R18（IPC/内存基线） | 88% | 待定 | OpenBitFun | 7/8 项通过：E2E 21/21、dev R16 25/25（inprocess/process）、打包 16/16、Worker 无孤儿；A/B RSS 与首 token 两项已说明、待批准（默认保持 `inprocess`） |
| R20 | 插件 v1 契约边界与开发者工具链 | `/v1` 导出契约、`plugin new/check/apply`、`testPlugin` | 已完成 | R18、R19 进程加载边界稳定 | 100% | 2026-12-24 | OpenBitFun | 边界/权限/三态/热重载/CLI 测试全过，`plugin check --json` 合法 0 / 越界 1（`PLUGIN_IMPORT_FORBIDDEN` 指明 `index.mjs`）；打包插件启停与热重载 200 实测通过；详见「证据记录」 |
| R21 | 对象图主事实源与活对象上下文 | `things` World、presence/视图上下文 | 已完成 | R19（跨进程状态回执一致） | 100% | 2026-12-24 | OpenBitFun | 默认 `on`；`verify-shadow-r21.mjs` `checks=506 mismatches=0`；同事务回滚与 tombstone/回滚路径测试通过；打包双窗口同步 16/16；详见「证据记录」 |
| R22 | Agent 上下文自检索与研究自主闭环 | `context`、`docs` 插件 | 已完成 | R21（对象与来源关系一致） | 100% | 2026-12-24 | OpenBitFun | token 13 项全过（工具 10 / 4939 字符、deferred 11224）；打包真模型 8/8 自主 2 次 `object_search(kind="conversation")` 答对 7749/5521 并 UI 渲染；材料复用 `sourceHits=0`；详见「证据记录」 |
| R23 | 远程准入与真实远程运行时 | `public-address`、令牌准入、远程传输 | 已完成 | R17 统一入口、R22 上下文链路 | 100% | 2026-12-24 | OpenBitFun | 默认 `off`；单测与 `RemoteRuntimeTransport` 测试全过；正式 ZIP 全新解压经局域网 IP `10.83.47.132` 实测 15/15（配对/WS/负向/吊销/审计/无孤儿）；详见「证据记录」 |

## 跨阶段交付清单

- [x] 性能基准与 A/B 对比脚本可重复运行，核心指标回归超过阈值即失败（非口头流畅度）。
- [x] 会话执行在进程模式下运行于独立 OS 子进程，崩溃不波及后端与其他会话，空闲自动回收，Supervisor 状态来自真实进程而非 follower 镜像。
- [x] 外部与内置插件只经版本化 v1 SDK 契约开发，越界导入内部模块在静态检查与 `plugin check` 中失败。
- [x] 对象图在 `on` 模式成为主读源且与文档写入原子一致，支持一键回 `shadow`/`off`。
- [x] Agent 能在上下文被压缩或会话变长后，通过既有工具检索早期对话与研究来源，且不增加常驻 token 预算。
- [x] 远程客户端在非回环地址凭有效设备令牌调用统一入口与接收 WS 事件；无令牌/过期/撤销/越权 scope/伪造 Host 全部被拒绝并记审计。
- [x] 所有新能力随正式 ZIP 打包在真实安装包内验证；会话删除清理覆盖 worker 子进程终止、broker 清账与远程令牌吊销关联数据。

---

# R18：性能基准 A/B 与变异测试基线

## 阶段跟踪

**状态：** `已完成`  
**完成度：** `100%`  
**依赖：** 无  
**目标完成日期：** 待定  
**负责人：** OpenBitFun

## 目标与现状依据

先建立可重复的性能与测试有效性基线，再动进程拓扑与对象主读源，避免后续阶段凭体感宣称「更流畅」或「隔离无代价」。

现状可复用基础：
- [verify-workbench-r15.mjs](../../scripts/verify-workbench-r15.mjs) 已采集本地 Pane 切换 P95（阈值 ≤150ms）、远端 patch 合并应用 P95（≤300ms）与 `PerformanceObserver` `longtask` 长任务列表。
- [verify-workbench-r16.mjs](../../scripts/verify-workbench-r16.mjs) 提供真实 Electron + 生产 Supervisor 的启动/重启/插件压测驱动骨架（`_workbench-r16-driver.cjs`）。

## 改动与新增文件

| 路径（相对仓库根） | 动作 | 职责与约束 |
|---|---|---|
| `scripts/bench/run-bench.mjs` | 新增（≤600 行） | 统一基准入口：冷启动到健康、首屏可交互、Pane 切换 P95、远端 patch P95、持续流式 token 下帧间隔与 longtask 数、10 会话并发空闲 RSS、单会话 prompt→首 token IPC 开销 |
| `scripts/bench/compare-bench.mjs` | 新增（≤300 行） | A/B 对比两个基准 JSON：默认容忍度 P95 退化 ≤10%（且不超过绝对阈值上限），输出 Markdown/JSON 报告，超差退出码 1 |
| `scripts/bench/baseline.local-r18.json` | 新增（构建产物不入 git 或按仓库惯例登记基线文件） | 当前基线实测样本，记录机器信息、commit、测量轮次与均值/P95 |
| `scripts/bench/mutation-check.mjs` | 新增（≤400 行） | 变异测试试点：对纯函数核心模块做安全 AST/字符串变异（如比较符翻转、分支删除、返回常量），跑定向单测统计检出率，产出报告；首轮建基线，后续只准升不准降 |
| `package.json` 或 `scripts/` 命令说明 | 修改（若根 `package.json` 存在 scripts 则仅加脚本项，否则在 `scripts/bench/README.md` 记录命令） | 提供 `bench`、`bench:compare`、`mutation:check` 一键入口，不引入大型第三方测试依赖 |

## 接口设计

```ts
export interface BenchReport {
  schemaVersion: 1
  commit: string
  machine: { platform: string; cpu: string; memoryGb: number }
  samples: number
  metrics: {
    backendHealthMs: { p50: number; p95: number }
    paneSwitchP95Ms: number            // 阈值 ≤150ms
    remotePatchApplyP95Ms: number      // 阈值 ≤300ms
    streamLongTasksOver50Ms: number
    streamFrameGapP95Ms: number
    idleRssMbPerActiveSession: number
    promptRpcAckMsP95: number
  }
}
export interface MutationReport {
  schemaVersion: 1
  modules: Record<string, { mutants: number; killed: number; survived: number; scorePct: number }>
}
```

## 迁移策略与预算影响

- 纯度量与测试工具，不改变任何运行时行为，无需环境开关。
- 预算影响：token、类型债、体量棘轮均无变化；新增源码脚本位于 `scripts/`，仍保持单文件 ≤800 行；不新增 npm 依赖（优先用 Bun 内置能力与已有 Playwright/CDP 驱动）。

## 验收标准

- [x] `node scripts/bench/run-bench.mjs` 在干净临时数据目录连续运行 3 次成功，输出结构完整的 `BenchReport` JSON。
- [x] 基线实测值登记到本阶段「证据记录」，并确认既有阈值（Pane 切换 P95 ≤150ms、patch P95 ≤300ms）有实测数值支撑。
- [x] `compare-bench.mjs` 自检有效：喂入人为把 P95 放大 15% 的副本必须退出码 1，喂入退化 5% 的副本必须退出码 0。
- [x] 变异检查至少覆盖 3 个核心纯逻辑模块（如 `bun-sidecar/src/plugins/plugin-loader.ts` 依赖排序、`bun-backend/src/services/session-runtime.ts` 或 `web/src/hooks/chatTurns.ts` 内可抽离纯函数），首轮检出率写入基线并锁定为只升不降下限。
- [x] `bash scripts/verify-all-gates.sh` 全部通过，token/类型/体量棘轮持平。

## 证据记录

- **三次 `inprocess` 基准**：`node scripts/bench/run-bench.mjs --worker-mode inprocess --out artifacts/bench/r18-run-{1,2,3}.json` 连续 3 次退出码 `0`（每次 `samples=5`、干净临时数据目录、内部阈值全过），JSON 报告位于 `artifacts/bench/r18-run-1.json` ~ `r18-run-3.json`。
- **三次中位数基线**（`scripts/bench/baseline.local-r18.json`）：`backendHealthMs.p50=3349`、`backendHealthMs.p95=3480.76`、`paneSwitchP95Ms=15.3`（≤150 上限）、`remotePatchApplyP95Ms=25.1`（≤300 上限）、`streamLongTasksOver50Ms=0`、`streamFrameGapP95Ms=6.4`、`idleRssMbPerActiveSession=2.88`、`promptRpcAckMsP95=32.27`。
- **A/B 自检**：`node scripts/bench/compare-bench.mjs scripts/bench/baseline.local-r18.json artifacts/bench/selfcheck-plus15.json` → 退出码 `1`（`verdict=regression`，5 项 +15% 超容忍）；`... selfcheck-plus5.json` → 退出码 `0`（`verdict=pass`）。
- **变异基线**：`node scripts/bench/mutation-check.mjs` 退出码 `0`，报告 `artifacts/bench/mutation-report.json`；已锁定只升不降下限到 `scripts/bench/mutation-baseline.json`（未修改）：`plugin-loader.ts` 45.8%（11/24）、`web/src/hooks/chatTurns.ts` 70%（21/30）、`web/src/lib/runbook.ts` 56.7%（17/30）。
- **全门禁与预算**：`bash scripts/verify-all-gates.sh` 输出「全部闸门通过」exit 0；token 13 项、类型债 0/0、体量棘轮持平。正式 ZIP `MaxmaHere-2.8.16-portable-x64.zip`（SHA-256 `8d5f64740f7cec56524cccd18458a7abe3741418cbb18d9982bdb42abd8dfc67`，与 `.sha256` 一致），全新解压目录 `D:\Maxma\MaxmaHere\artifacts\pkg-unzip-final` 直跑 `MaxmaHere.exe`（包内后端 `resources/maxma/bun.exe`、Worker 入口 `resources/maxma/worker-bridge.js` 已验证存在），验收脚本默认清理 `data/`。完整逐条证据另存于 `dev_docs/r18-r23-acceptance-evidence.md`（全量门禁 `bash scripts/verify-all-gates.sh` 最终输出「全部闸门通过」exit 0，日志 `artifacts/verify-all-gates-final.log`：Sidecar 763/0、Backend 827/0、Desktop 23/0、Web 726/0、CORE 56 项 ≥65%、tsc/ESLint/UI 守卫/类型与体量棘轮全 PASS，token 13 项持平）。

---

# R19：会话级 Worker 独立进程隔离

## 阶段跟踪

**状态：** `进行中`  
**完成度：** `88%`  
**依赖：** R18  
**目标完成日期：** 待定  
**负责人：** OpenBitFun

## 目标与现状依据

把会话 Agent 执行从后端进程内内存 Map 迁移为「按会话独立 bun 子进程」：崩溃隔离、按需启动、空闲回收、跨会话不可达；同时保持现有前端 WS 协议与后端路由无感。

现状核查结论（决定本阶段接口与迁移方式的事实）：
- [session-bridge.ts](../../bun-sidecar/src/session-bridge.ts) 已实现 stdio 逐行 JSON-RPC 入口（`stdin` 请求、`stdout` `method:"event"` 通知、`SIGTERM/SIGINT` 优雅 `shutdown` 释放会话并退出 0），复用 `PI_RPC_METHODS` 且有引擎边界测试与 `entry-smoke.test.ts`；但 [agent-rpc.md](../../docs/contracts/agent-rpc.md) 与 `build.ps1` 明确其**当前无生产运行时调用方**（仅契约测试/dev 调试）。
- [server.ts](../../bun-backend/src/server.ts) `callKernelRpc` 当前在进程内直接调用 `handlePiSessionRpc({ sessions: hubSessions, ... })`；`ensureLiveSession` 负责内存会话复活。
- [main.cjs](../../desktop/electron/main.cjs) Supervisor 配置了 `followers: { sidecar: "backend", worker: "backend" }`，`sidecar`/`worker` 状态只是 backend 镜像。
- 跨进程后必须同步解决的进程归属问题：内存 `deckCommandBroker`/`canvasCommandBroker` 在 Worker 内调用工具时需把 `deck_command`/`canvas_command` 经事件通知后端，再由后端把前端回的 `deck_agent_result`/`canvas_agent_result` 定向转发回原 Worker；审批（approvalGate）、`ask_user`、plan 应答同理经后端 RPC 转发回该会话 Worker。SQLite 已通过 WAL + `busy_timeout=5000` 支持多进程访问同一 `agent-store.db`。
- `SessionRuntimeRegistry` 与部分后端代码读取 `hub.sessions` 同步字段（`isStreaming`、`isBashRunning`、`approvalGate.pendingCount()`）。进程模式下后端保留一个**会话句柄代理**（同步只读状态由 Worker 心跳/事件镜像刷新，命令方法经 `callKernelRpc` 路由），避免一次性把几十个同步读取点改成 async。

## 改动与新增文件

| 路径（相对仓库根） | 动作 | 职责与约束 |
|---|---|---|
| `bun-sidecar/src/session-bridge.ts` | 修改（≤800 行） | 支持单会话 Worker 模式：环境参数指定 `MAXMA_WORKER_SESSION_ID` 与 `MAXMA_WORKER_PARENT_PID`，拒绝非本 `sessionId` 的会话级 RPC（`SESSION_SCOPE_MISMATCH`），父进程失联（心跳/pid 检测）自动退出，转发优雅退出信号 |
| `bun-sidecar/src/worker/state-snapshot.ts`（或并入既有 bridge 辅助文件） | 新增（如新建 ≤300 行） | 周期与状态变化时向 stdout 发送轻量 `session_state_mirror` 通知（`isStreaming`/`isBashRunning`/`isIdle`/`pendingApprovals`/`model`），供后端镜像缓存使用 |
| `bun-backend/src/services/session-worker-runner.ts` | 新增（≤700 行） | `SessionWorkerRunner`：spawn 子进程（`bun-sidecar/bun.exe run src/session-bridge.ts`，打包态用 `resources/maxma/bun.exe`）、stdio JSON-RPC 请求-响应关联、超时（分方法默认 15s，prompt/任务类按既有语义立即 ack 或长超时）、崩溃检测与自动重启计数、`stopWorker(sessionId)` 优雅退出（超时 5s 后 kill）、并发上限 LRU 回收空闲 Worker |
| `bun-backend/src/services/session-worker-proxy.ts` | 新增（≤350 行） | 后端 `hub.sessions` 兼容句柄代理与 broker 双向桥接：Worker broker 事件 → 后端广播；WS `deck_agent_result`/`canvas_agent_result` → 后端解析并路由回对应 Worker |
| `bun-backend/src/server.ts` | 修改 | `callKernelRpc` 按 `sessionWorkerMode()` 分流到 `SessionWorkerRunner` 或原 in-process 路径；会话删除/destroy 联动 `stopWorker` |
| `bun-backend/src/services/session-cleanup.ts` 与 `bun-backend/src/services/runtime-entry.ts` | 小改 | 会话删除确保终止对应 Worker 子进程；`session_state` 在进程模式下读取代理镜像或直接向 Worker 查询 `get_session_state` |
| `desktop/electron/main.cjs` 与 `desktop/electron/runtime-supervisor.cjs` | 修改（按既有 ≤800 行基线） | 去掉生产 `followers` 镜像假设：Supervisor 在进程模式下把 backend、动态 Worker 进程（或 worker 池聚合健康 + 明细 pid 列表）、browser 的真实状态上报诊断抽屉；`restart` 接口兼容指定会话 Worker 重启 |
| `web/src/lib/runtimeTransport.ts` 或诊断抽屉 | 小改（仅当 ProcessHealth 需扩展可选字段时） | 若展示真实 Worker 进程 pid 明细，新增可选字段而非破坏原 `ProcessName` 联合类型 |

## 接口设计

```ts
export type SessionWorkerMode = "inprocess" | "process"; // 默认 inprocess，验收后灰度切 process
export function sessionWorkerMode(): SessionWorkerMode; // 读 MAXMA_SESSION_WORKER_MODE

export interface SessionWorkerInfo {
  sessionId: string
  pid: number
  status: "starting" | "ready" | "busy" | "idle" | "restarting" | "stopped" | "failed"
  startedAt: number
  lastActiveAt: number
  restartCount: number
  rssBytes?: number
}

export interface SessionWorkerRunner {
  ensureWorker(sessionId: string, cwd: string): Promise<SessionWorkerInfo>
  callRpc(sessionId: string, method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<KernelRpcResult>
  stopWorker(sessionId: string, reason?: string): Promise<void>
  listWorkers(): SessionWorkerInfo[]
  onWorkerEvent(sessionId: string, event: { type: string; payload: Record<string, unknown> }): void // 内部接 kernelEventSink
}
```

配置项：
- `MAXMA_SESSION_WORKER_MODE=inprocess|process`（默认 `inprocess`，灰度完成后经单独确认改默认 `process`）。
- `MAXMA_WORKER_IDLE_TIMEOUT_MS`：默认 `1_800_000`（30 分钟），空闲判定须排除 `isStreaming`/待审批/待用户回答状态。
- `MAXMA_WORKER_MAX_PROCESSES`：默认 `6`，超限时优先淘汰最久未活跃且非 busy 的 Worker；无可淘汰空闲 Worker 时拒绝新 Worker 启动并返回 `WORKER_POOL_FULL`（`retryable: true`），不静默挤掉正在运行的会话。
- `MAXMA_WORKER_MAX_RESTARTS`：默认 `3`（单 Worker 连续崩溃上限，区别于桌面 Supervisor 的 backend 重启上限）。

## 迁移策略

1. 先让 `session-bridge.ts` 单会话模式与 `SessionWorkerRunner` 在 `inprocess` 默认下只作为可测试模块存在；`MAXMA_SESSION_WORKER_MODE=process` 时全链路（对话、steer、cancel、统一入口、工具 broker、审批、shell）切换到子进程执行。
2. 兼容期：`inprocess` 路径与 `handlePiSessionRpc` 原封保留，`session-bridge.ts` 原有 `handleRpcRequest` 导出与契约测试不断裂；引擎边界测试继续覆盖 `PI_RPC_METHODS` 与入口一致性。
3. 进程切换只在会话空闲且无未落盘审批时生效；运行中切换开关仅对新 prompt 生效并写入审计提示。
4. 数据回滚：Worker 进程崩溃后复用既有 `ensureLiveSession` + 磁盘 JSONL 恢复逻辑（在对应 Worker 进程内执行恢复），Runtime 事件 epoch 变化由既有快照+回放机制处理。
5. 打包产物：`build-desktop-portable.ps1` 与 `build-server.mjs` 需确保 `session-bridge.ts` 在包内可被 `bun.exe` 直接以文件路径运行（校验 `resources/` 下源码或独立 worker bundle 文件存在，不依赖 dev-only 路径）。

## 验收标准

- [x] 单测覆盖：`session-bridge` 单会话归属拒绝（跨 sessionId RPC 返回错误不执行）、父进程失联退出、优雅 shutdown 清理 dispose；`SessionWorkerRunner` 请求关联、超时、并发上限与无空闲可淘汰返回 `WORKER_POOL_FULL`、空闲回收不杀 busy 会话。
- [x] 崩溃隔离实测：对会话 A 的 Worker 子进程外部 `taskkill /F`，会话 B 与后端 HTTP `/api/health` 保持可用，会话 A 标记非 ready 后重试自动拉起新 pid 并恢复持久化历史；后端 `hub.sessions` 不再误报 ready。
- [x] 空闲回收实测：设置短 `MAXMA_WORKER_IDLE_TIMEOUT_MS`（测试用 5s）后 Worker 进程退出且后端句柄状态正确，下次 prompt 自动唤醒新 pid 并继续对话上下文。
- [x] 跨进程面板回执：进程模式下经统一入口执行 `deck_command` 与 `canvas_command`，命令帧经后端到真实面板、面板回执再回 Worker 工具结果，`revision`/`runId`/`materialIds` 完整且跨会话不串台（A 会话回执不能 resolve B 会话请求）。
- [x] 审批与 steer/cancel 跨进程链路：进程模式下 `approvalGate`、`ask_user` 应答能路由回 Worker；`steer`/`cancel` 在运行中命中对应 Worker。
- [x] 真实 Electron 面板 + 打包 ZIP 安装包在 `MAXMA_SESSION_WORKER_MODE=process` 下跑通统一入口对话、演示、画布、删除会话（确认子进程 pid 已退出且无孤儿进程）与 R16 25 项回归。
- [ ] 对照 R18 基线给出 `process` 与 `inprocess` 的 A/B 对比：prompt RPC ack 延迟、会话切换延迟、10 会话空闲 RSS，全部不超过容忍阈值或已在预算变更记录中说明并获用户批准。（已说明、待批准：Pane 切换 P95 在容忍内；首 token P95 与单会话空闲 RSS 超出 10% 容忍，用户已确认默认保持 `inprocess` 不切 `process`）
- [x] 预算 13 项 token 指标、类型债与体量棘轮全部持平，`bash scripts/verify-all-gates.sh` 全过。

## 证据记录

- **单测**：Sidecar 全量 `763 pass / 0 fail`（含 `session-worker-bridge.test.ts` 7 pass、proxy 与池测试；覆盖跨 sessionId RPC 拒绝、父进程失联 watchdog 退出、优雅 shutdown dispose/broker 清账、Runner 超时/并发上限 `WORKER_POOL_FULL`/不杀 busy）；desktop 全量 `23 pass / 0 fail`（含新增 `desktop/tests/worker-supervisor-client.test.mjs` 可达性翻转刷新与 401 重试用例）。
- **专项 E2E**：`bun scripts/verify-session-worker-r19.mjs` 退出码 `0`，**21 pass / 0 fail**（报告 `artifacts/r19-session-worker-report.json`，日志 `artifacts/verify-r19-final.log`）。样本与 pid 轨迹：`backendPid=16132`，会话 A `203071c3453742c58166e19b5be215b5`（`workerA=2452`）、B `11a079bf6a044db98161f3dc4a33d8f5`（`workerB=7852`）；外部 `taskkill` A 后后端 `/api/health` 与 B 正常、`hub.sessions` 不误报旧 A ready，重试拉起 `oldPid=2452 → newPid=10920` 并从 JSONL 恢复历史；5s 空闲回收 `idlePidA=21004` 退出（`alive=false`），唤醒 `wakePid=21768` 延续上下文；退出清理 `seen=5 survivors=0` 无孤儿。
- **跨进程面板/审批回执**：`deck_command` `ok=true rev=7 runId=chat:203071c3453742c58166e19b5be215b5:07b621d00e4b48bab46bd7a9cbc27001 materialIds=["mat-panel-a1"]`（B 伪造回执不串台）；`canvas_command` `ok=true rev=4 materialIds=["mat-canvas-a2"]`；`ask_user` 往返完成回合（`toolResults=1`），steer `runId=c06f2c5c2dc848d6aa0decc1349f0530`、cancel `cancelOk=true stubAborts=1`，慢流 prompt 立即 ack，shell `status=200 exit=0`。
- **双模式真实 Electron 与安装包回归**：dev `bun run scripts/verify-workbench-r16.mjs` 默认模式 25/25（exit 0，`sessionId=ef0bf3e305924437a89263d62e66ba29`）与 `MAXMA_SESSION_WORKER_MODE=process` 25/25（exit 0，`sessionId=f6a35af4f35542a09772988d837354fa`，`consoleErrors=[]`），日志 `artifacts/dev-r16-inprocess-final.log`、`dev-r16-process-final.log`。正式 ZIP 全新解压 `bun scripts/verify-packaged-desktop-r16.mjs <dir>`：默认 16/16（`sessionId=63e00009cc6145abb6f32e6eee3eb9f8`）、`process` 16/16（`sessionId=84d019960e4844858d6e6702982ed9d7`，UI 手动重启与 `taskkill` 崩溃恢复后进程列表全 `ready`，删会话子进程退出无孤儿），退出码均 `0`。
- **A/B 对比**（基线 `baseline.local-r18.json` vs `artifacts/bench/r19-process-median.json`，最终代码 2 轮 `run-bench --worker-mode process` 中位数，`compare-bench` 报告 `artifacts/bench/r19-process-vs-inprocess.md`）：冷启动 p50 `3224.67`（-3.71%）、Pane 切换 P95 `16.25ms`（+6.21%，≤150）均通过；以下两项超出 10% 容忍：
  - `promptRpcAckMsP95`（首 token P95）：`32.27ms → 49.4ms`（+53.08%，超上限 35.5ms）——**已说明、待批准**。
  - `idleRssMbPerActiveSession`：`2.88MB → 135.445MB`（+132.57MB，10 会话约 +1.33GB）——**已说明、待批准**（独立 Bun Worker 常驻私有内存固有开销）。
  - 预算变更审批状态：RSS 与首 token 两项均为「**已说明、待批准**」。用户已确认 `MAXMA_SESSION_WORKER_MODE` **默认保持 `inprocess` 不切 `process`**，仅按需通过环境变量显式开启；token/类型/体量基线文件零变更。完整对比表与逐条证据见 `dev_docs/r18-r23-acceptance-evidence.md`。

---

# R20：插件 v1 契约边界与开发者工具链

## 阶段跟踪

**状态：** `已完成`  
**完成度：** `100%`  
**依赖：** R18、R19  
**目标完成日期：** 待定  
**负责人：** OpenBitFun

## 目标与现状依据

借鉴 Roam `/v1` 契约导出与 `plugin new/check/apply`、`testPlugin`：让插件只依赖公开、稳定、版本化的契约面，改插件可以单插件安全重载，插件运行权限与密钥读取受硬约束。

现状依据：
- 插件契约与注册表在 [plugin-contract.ts](../../bun-sidecar/src/plugins/plugin-contract.ts)、[plugin-registry.ts](../../bun-sidecar/src/plugins/plugin-registry.ts)、[plugin-loader.ts](../../bun-sidecar/src/plugins/plugin-loader.ts)（含 `orderPluginIdsByDependencies` 与 `loadTrustedPluginsFromDir`）和 `plugin-capability-overlay.ts`。
- [plugin-capability-overlay.ts / plugin-loader] 当前外部受信任插件以文件路径加载 `.mjs`，可直接相对 import 仓库内部模块（此前 R16 测试外部插件就是这么写的），没有包导出层边界；`apiVersion` 只校验版本号不限制导入面。

## 改动与新增文件

| 路径（相对仓库根） | 动作 | 职责与约束 |
|---|---|---|
| `bun-sidecar/src/plugin-sdk/v1/index.ts`、`types.ts` | 新增（单文件 ≤400 行） | 插件可见的唯一公开类型与运行时入口（`MaxmaPlugin`、`MaxmaPluginManifest`、工具 descriptor、capability/doc 注册器接口、`plugin:context` 受限句柄），不 re-export 任何内部可写 Map 或数据库句柄 |
| `bun-sidecar/src/plugin-sdk/v1/runtime.ts` | 新增（≤400 行） | 插件上下文受限能力：`logger`、`getSecret(key)`（仅限本插件命名空间）、`storage`（按插件 id 隔离 KV）、`events`（订阅本插件授权事件）、`fetch`（走公网 SSRF 校验） |
| `bun-sidecar/src/plugin-sdk/v1/testing.ts` | 新增（≤500 行） | 对标 `testPlugin`：以生产注册器构建单个 facet、捕获注册的工具/能力/文档，支持直接执行工具并断言回执，随源码对插件作者导出 |
| `bun-sidecar/package.json` | 修改 | 增加受控 `exports` 映射（如 `"./v1"`、`"./v1/runtime"`、`"./v1/testing"` 指向 `plugin-sdk/v1/*`），不扩大 `exports` 暴露内部 `src/*`（注意打包与测试对现有深路径 import 的影响，内部调用保持相对路径） |
| `bun-sidecar/src/plugins/plugin-boundary.ts` | 新增（≤400 行） | 静态导入边界检查：扫描插件入口 `.ts/.mjs` 的 import 说明符，仅允许 Node/Bun 内置白名单、声明依赖与公开 SDK 子路径，拒绝 `../../bun-backend/...`、`src/kernel/*` 等越界路径 |
| `bun-sidecar/src/plugins/plugin-loader.ts` | 修改（遵守体量棘轮，超限则拆模块到 `plugin-permissions.ts`） | 接入加载前边界检查（按 `MAXMA_PLUGIN_SDK_STRICT` 三态分流）与目录权限检查；支持 `unloadPlugin(id)` 后按 id 热重载单个受信任插件而不重启后端 |
| `bun-sidecar/src/plugins/plugin-security.ts` | 新增（≤450 行） | 目录权限校验（POSIX `stat.mode` 非 group/other 可写、文件 0600/目录 0700 规则；Windows 用 ACL/所有者校验并如实记录平台差异，拒绝不可验证的共享可写目录）；插件 secrets 命名空间存取（加密落盘，密钥与全局 `credential.key` 隔离或按插件派生密钥） |
| `scripts/plugin-cli.mjs` | 新增（≤500 行） | 对标 `pi-roam plugin` 本地命令：`new <dir>`（生成只 import SDK 的模板与 manifest）、`check <dir>`（输出每项发现，越界/权限/manifest 错误时 exit 1，`--json`）、`reload <id>`（调用本地 loopback 后端接口触发单插件重载） |
| `bun-backend/src/routes/plugins.ts` | 小改 | 增加本地重载接口（如 `POST /api/plugins/:name/reload`），仅限 loopback 与受信任插件，返回重载后工具/Pane/能力 diff |

## 接口设计

```ts
export interface PluginContextV1 {
  readonly pluginId: string
  logger: { info(msg: string, meta?: unknown): void; warn(msg: string, meta?: unknown): void; error(msg: string, meta?: unknown): void }
  getSecret(key: string): Promise<string | undefined>
  setSecret(key: string, value: string): Promise<void>
  getState<T = unknown>(key: string): Promise<T | undefined>
  setState(key: string, value: unknown): Promise<void>
  fetch(input: string, init?: RequestInit): Promise<Response>
}
export interface PluginCheckIssue {
  code: "PLUGIN_IMPORT_FORBIDDEN" | "PLUGIN_DIR_WRITABLE" | "PLUGIN_MANIFEST_INVALID" | "PLUGIN_API_INCOMPATIBLE"
  message: string
  file?: string
}
```

迁移开关 `MAXMA_PLUGIN_SDK_STRICT`：
- `off`：完全按旧方式加载受信任目录插件（应急回滚）。
- `shadow`（默认起步）：加载旧逻辑不变，后台执行边界与权限检查并在插件详情 `diagnostics` 中记录问题（不阻断）。
- `on`：加载前硬校验，存在越界 import 或目录权限违规即拒绝该插件加载并展示明确原因，不影响其他插件与核心面板。

## 迁移策略

1. 先把 9 个内置插件的定义核对为只依赖公开类型（内置代码在宿主内，允许共享内部实现但公开注册面必须满足 `v1` 类型），内置插件不作为外部越界测试样本。
2. 外部受信任插件默认走 `shadow`，旧插件 import 内部路径不会立刻挂；灰度期在诊断抽屉给出迁移提示，用户在插件详情可看到 `PLUGIN_IMPORT_FORBIDDEN` 具体文件。
3. 单插件重载回滚：新实例注册失败时保留旧实例与旧工具列表（先构建新 sink 再原子替换 registry overlay），失败不影响已有会话文档与材料数据。
4. secrets 迁移：本阶段不强行搬迁旧插件读取全局 env 的行为，只让 SDK `getSecret/setSecret` 提供合规路径；SDK 上下文不暴露全局环境变量明文接口。

## 预算影响

- token：无新增模型工具，`plugin-sdk` 为代码层接口；系统提示词与工具 schema 预算保持基线值。
- 类型债 0/0；新文件单文件 ≤800 行；若 `plugin-loader.ts` 接近基线行数上限则把权限与安全逻辑放入 `plugin-security.ts`，不往上堆。

## 验收标准

- [x] `plugin-boundary.test.ts` 覆盖允许/拒绝 import 矩阵：合法相对本插件目录内文件、公开 SDK 子路径、`node:` 内置可通过；`../../bun-backend/src/...`、跨插件越界读取兄弟插件私有文件、绝对路径指向宿主 `src/` 均判 `PLUGIN_IMPORT_FORBIDDEN`。
- [x] `plugin-security` 权限测试：在临时目录构造 group/other 可写目录与不可写目录，验证 POSIX 拒绝/放行规则（Windows 下验证非本用户可写 ACL 拒绝与当前用户私有目录放行），不可验证平台行为有明确测试说明。
- [x] `testPlugin` 测试辅助实测可用：新测试用它在独立 registry 中注册一个示例插件并执行工具返回正确 `MaxmaToolResult`；SDK `getSecret` 只能读到本插件命名空间值，读不到其他插件或全局 key。
- [x] CLI 端到端：`bun scripts/plugin-cli.mjs new` 生成插件目录，`check` 对合法目录退出 0、对注入越界 import 的目录退出 1 且输出含具体文件名；通过 `check` 的生成插件可被 `plugin-loader` 实际加载并注册工具。
- [x] 单插件热重载原子性测试：构造新版本 `reload` 故意抛错与正常成功两种情况；抛错时旧工具列表与旧实例仍可用，成功时工具/Pane/能力 overlay 一致更新且无重复注册。
- [x] `MAXMA_PLUGIN_SDK_STRICT=off/shadow/on` 三态在单元测试与后端路由测试全覆盖；`bash scripts/verify-all-gates.sh` 全过、预算棘轮持平。

## 证据记录

- **测试文件与数量**：`plugin-boundary.test.ts`、`plugin-security.test.ts`、`plugin-cli.test.ts`、`plugin-hot-reload.test.ts`、`plugin-sdk-v1.test.ts` 等目标集连同 R21/R22 单测运行 `50 pass / 0 fail / 1 skip`（POSIX chmod 用例在 Windows 平台跳过，Windows icacls ACL 解析与非本用户可写拒绝/私有目录放行实测通过；Windows 下用 `SystemRoot/System32/whoami.exe` 绝对路径取真实用户避免 MSYS whoami 误判）；全量 Sidecar `763 pass / 0 fail`；Backend `plugin-reload-r20.test.ts` 等目标集 `12 pass / 0 fail`、全量 `827 pass / 0 fail`。
- **CLI `new`/`check`/`reload` 实测**：`bun scripts/plugin-cli.mjs new <parent>/<id>` 生成插件；`bun scripts/plugin-cli.mjs check <dir> --json` 合法目录 exit `0`；向 `index.mjs` 注入 `import internalThing from '../../bun-backend/src/db/core'` 后 `check --json` exit `1`，JSON 输出含 `PLUGIN_IMPORT_FORBIDDEN` 与文件名 `index.mjs`；修回后经 `plugin-loader` 实际加载并注册工具（`plugin-cli.test.ts` 自动化通过）。`plugin-cli.mjs reload` loopback 成功 exit 0 打印 diff、失败 exit 1。
- **三态行为**：`MAXMA_PLUGIN_SDK_STRICT=off` 不检查照常加载；默认 `shadow` 照常加载并记录含文件名的 `PLUGIN_IMPORT_FORBIDDEN` 诊断；`on` 拒绝越界插件不影响其他健康插件与核心、已打开文档可读。`plugin-boundary.test.ts` 与 `plugin-hot-reload.test.ts` 三态全覆盖，热重载失败保留旧实例/旧工具/旧状态、成功原子替换无重复注册。
- **打包安装包插件启停/重载**：正式 ZIP 全新解压下 `verify-packaged-r23.mjs` 外部插件 `pkg_r23_ext` 热重载 HTTP `200`（`ok:true`、`status:"loaded"`）；`verify-packaged-desktop-r16.mjs`（默认与 `process` 各 16/16，exit 0）验证内置/外部/不兼容插件注册、依赖冲突守卫、deck 插件停用文档保留禁写与重开恢复可写回执、外部工具随启停生效。全量门禁与预算棘轮全过。

---

# R21：对象图主事实源与活对象上下文

## 阶段跟踪

**状态：** `已完成`  
**完成度：** `100%`  
**依赖：** R19  
**目标完成日期：** 待定  
**负责人：** OpenBitFun

## 目标与现状依据

让对象图从「默认 shadow 的投影索引」升级为可默认主读的事实源，并让人和 Agent 在同一个工作台上下文里看到彼此正在关注的对象与选中范围（轻量 presence，不引入 CRDT）。

现状依据：
- [graph-mode.ts](../../bun-sidecar/src/runtime/graph-mode.ts) 中 `MAXMA_OBJECT_GRAPH` 未设置时默认返回 `shadow`；`object-store.ts` 提供 `getObjectGraphShadowStats()`（`checks/mismatches/lastMismatchAt`）与 `readThroughObject(s)` 回退旧表逻辑。
- [doc-store.ts](../../bun-sidecar/src/store/doc-store.ts) `saveDocument` 先在主事务写 `docs` 提交（第 170 行附近），随后**另起一个独立事务** `syncDocumentObject`（第 173–176 行）：两个事务之间进程崩溃会导致文档已更新但对象图投影缺失。
- 对象删除与 tombstone、孤儿 `object_links` 清理由 R12/R16 会话清理链路处理，单事务原子性需统一覆盖文档与对象写入。

## 改动与新增文件

| 路径（相对仓库根） | 动作 | 职责与约束 |
|---|---|---|
| `bun-sidecar/src/store/doc-store.ts` 与 `agent-store.ts`（材料写路径） | 修改（注意体量棘轮，超限部分拆到 `object-sync.ts`） | 把业务表写入与 `objects`/`object_links` 投影放进**同一个 SQLite transaction**：投影写失败整体回滚；`MAXMA_OBJECT_GRAPH=off` 时跳过对象投影写入保持旧行为 |
| `bun-sidecar/src/runtime/graph-mode.ts` | 修改 | 支持 `on` 默认（灰度完成后），保留 `off`/`shadow` 显式设置；`graphEnabled()` 与 `graphMode()` 语义不破坏既有单测预期，同步更新受默认值影响的测试 |
| `bun-sidecar/src/store/object-store.ts` 与 `object-adapters.ts` | 修改 | `readThroughObject(s)` 在 `on` 下读对象图并对缺失对象按需从旧源懒回填（只读校验后写回或统一由写路径保证，遵守不复活 tombstone 约束）；定期对账接口或启动校验统计 `mismatches` |
| `bun-sidecar/src/contracts/maxma-object.ts`（或新文件 `context-presence.ts`） | 小改 / 新增（≤300 行） | 新增工作台活动上下文类型 `WorkbenchPresence`：当前活动面板、聚焦对象 `objectId`、选中元素 id 列表或幻灯片 id、用户选区文字摘要（截断 ≤500 字符）、更新时间 |
| `bun-backend/src/services/session-runtime.ts` 与 `routes/runtime.ts` | 小改 | `session_state` 回执中附带当前会话最新 `presence`（可选字段，不破坏既有字段）；`RuntimeCommandEntry` 提供内部 `presence` 读取接口（不新增顶层命令 kind） |
| `web/src/components/workbench/WorkbenchHost.tsx` 或面板 controller 同步处 | 小改（遵守 ≤800 行基线） | 面板切换、选中演示页/元素、选中画布元素或文字选区时，经节流（如 500ms 合并）上报后端 presence 更新接口；无 WS 时降级本地状态，不刷报错 |

## 接口设计

```ts
export interface WorkbenchPresence {
  sessionId: string
  pane: string | null               // deck | canvas | materials | browser ...
  objectId?: string
  selectedIds?: string[]            // slideId / elementId，上限 50 个
  selectionText?: string            // 截断 500 字符
  updatedAt: number
}
// REST 扩展：
// PUT /api/runtime/:sessionId/presence   body: Omit<WorkbenchPresence, "sessionId"|"updatedAt"> → 返回 { ok, presence }
// GET  /api/runtime/:sessionId/state 与 RuntimeCommandEntry({ kind: "session_state" }) → state.presence?: WorkbenchPresence
```

`MAXMA_OBJECT_GRAPH` 迁移规则：
- `off`：不读不写 `objects` 索引，完全走旧数据源。
- `shadow`：写 `docs`（同事务投影）+ 读时新旧对比并累计 `getObjectGraphShadowStats()`，返回旧源结果。
- `on`（目标默认）：同事务写投影 + 对象图优先读；读异常回退旧源并记录诊断事件；显式 `MAXMA_OBJECT_GRAPH=shadow` 随时回滚。

## 迁移策略

1. 上线 `on` 默认值前先跑一致性门禁：在 `shadow` 模式下跑全量后端/sidecar 测试与真实模型工作台压测，`getObjectGraphShadowStats().mismatches` 必须为 0 或逐项解释并修复（不允许把正常不一致调成容忍值掩盖）。
2. 默认 `shadow` → 默认 `on` 作为单独一次可追踪变更提交，开关保留，回滚无需改代码（环境变量改回 `shadow` 即恢复旧主读）。
3. 同事务改造兼容旧库：对历史已经「有 docs 无 objects」的行，首次 `on` 读到时按既有 `loadDeckDocument` 懒回填规则补齐；不回填 tombstone 已删对象。
4. presence 纯易失状态存内存 + 不落 SQLite 业务表，会话切换或超时（如 5s 未心跳视为过期，返回 `null`）自动清空，不参与文档 revision 冲突判定。

## 预算影响

- 系统提示词与默认工具数不变；`session_state` 的 `presence` 仅返回给显式查询的调用方，不自动每轮拼进系统提示（如需模型感知，通过工具按需读取，复用既有工具参数，不增字符上限）。
- 类型债与文件体量棘轮全持平。

## 验收标准

- [x] 原子性故障注入测试：注入 `syncDocumentObject` 抛错时，`saveDocument` 返回未保存且 `docs` 表不出现新 revision（同事务回滚）；关闭 `MAXMA_OBJECT_GRAPH` 时不写投影仍能正常保存 `docs`。
- [x] `shadow` 对账门禁报告：全量 Sidecar/Backend 测试 + 真实面板并发写/双窗口同步场景下 `mismatches === 0`（或列明修复后的最终对账脚本输出 0），`getObjectGraphShadowStats` 可读取 `checks` 计数。
- [x] 不复活 tombstone、跨会话隔离、孤儿 `object_links` 清理在 `on` 默认下全部有测试覆盖，旧 `readThrough` 测试与 graph off 兼容测试（如 `documentReceipt` 返回 `{}`）按模式断言正确。
- [x] 默认 `MAXMA_OBJECT_GRAPH` 切换为 `on` 后，既有依赖默认值的测试同步更新并通过；显式设置 `shadow`/`off` 时行为与改造前一致（回滚路径实测）。
- [x] presence 节流与过期测试：前端切换演示页/选中画布元素后，后端 `GET /api/runtime/:id/state` 与 `session_state` 命令返回对应 `objectId`/`selectedIds`；超过 TTL 无更新自动消失；会话删除后 presence 清理。
- [x] 真实 Electron 双窗口 + 打包 ZIP 安装包实测：双窗口 `deck_command`/`canvas_command` 与本地编辑并发同步无丢 revision，`session_state` 读到正确 presence；`bash scripts/verify-all-gates.sh` 全过、预算全持平。

## 证据记录

- **默认 `on` 与回滚实测**：`graph-mode` 默认 `MAXMA_OBJECT_GRAPH=on`；`object-graph-atomic.test.ts`（6 pass）与 `migration-switches-sidecar.test.ts`（12 pass，含旧库原地升级不丢行）验证显式 `shadow`/`off` 行为与改造前一致（`graph off ... documentReceipt returns {}`）、懒回填不复活 tombstone、跨会话隔离与孤儿 `object_links` 清理。全量 Sidecar `763 pass / 0 fail`、Backend `827 pass / 0 fail`（既有依赖默认值测试全部同步通过）。
- **原子性故障注入**：注入 `syncDocumentObject` 抛错时 `saveDocument` 返回未保存且 `docs` 表无新 revision（同事务回滚）；材料投影失败回滚材料行、`shadow` 保留源写；`off` 跳过投影仍正常保存 `docs`（测试名 `doc save rolls back docs row when syncDocumentObject fails in projection` 等）。
- **`shadow` 对账**：`bun scripts/verify-shadow-r21.mjs`（双会话/双窗口异步并发写 deck/canvas/材料 + readThrough 对账）退出码 `0`，报告 `artifacts/r21-shadow-report.json`：`getObjectGraphShadowStats()` 读取 `checks=506`、`mismatches=0`（`lastMismatchAt=null`）。
- **presence 回执与过期**：`workbench-presence-r21.test.ts` 验证 `PUT /api/runtime/:id/presence` 后 `GET /state` 与 `session_state` 命令返回 `objectId`/`selectedIds`，TTL 无心跳自动消失、会话删除清理；打包实测 `session_state` 回执 `presence={pane:"deck", objectId:"deck:lan-r23-obj", selectedIds:["slide-a","slide-b"], selectionText:"远程选中片段"}`。
- **真实 Electron 双窗口 + 打包 ZIP 实测**：正式 ZIP 全新解压 `verify-packaged-desktop-r16.mjs`（`on` 默认下 `inprocess` 与 `process` 各 16/16，exit 0）`dual_window_unified_read_and_remote_patch_dom_sync=true`（`mainDomSynced=true`、`popDomSynced=true`、`patchRunId=run-pkg-dual-sync`、`patchRevision=2`）、冲突回执含 `currentRevision`、删会话后目标 `docs/objects/object_links/agent_runs` 等全 0 且对照会话保留（`totalLinks=0`）。安装包样本 `sessionId=63e00009cc6145abb6f32e6eee3eb9f8`、`deckObjectId=deck:63e00009cc6145abb6f32e6eee3eb9f8`、`canvasObjectId=canvas:63e00009cc6145abb6f32e6eee3eb9f8`，崩溃自愈 `pid 6420 → 26376` 窗口不重载。全量门禁与预算棘轮全过。正式 ZIP `MaxmaHere-2.8.16-portable-x64.zip`（SHA-256 `8d5f64740f7cec56524cccd18458a7abe3741418cbb18d9982bdb42abd8dfc67`，与 `.sha256` 一致），全新解压目录 `D:\Maxma\MaxmaHere\artifacts\pkg-unzip-final` 直跑 `MaxmaHere.exe`（包内后端 `resources/maxma/bun.exe`、Worker 入口 `resources/maxma/worker-bridge.js` 已验证存在），验收脚本默认清理 `data/`。完整逐条证据另存于 `dev_docs/r18-r23-acceptance-evidence.md`（全量门禁 `bash scripts/verify-all-gates.sh` 最终输出「全部闸门通过」exit 0，日志 `artifacts/verify-all-gates-final.log`：Sidecar 763/0、Backend 827/0、Desktop 23/0、Web 726/0、CORE 56 项 ≥65%、tsc/ESLint/UI 守卫/类型与体量棘轮全 PASS，token 13 项持平）。

---

# R22：Agent 上下文自检索与研究自主闭环

## 阶段跟踪

**状态：** `已完成`  
**完成度：** `100%`  
**依赖：** R21  
**目标完成日期：** 待定  
**负责人：** OpenBitFun

## 目标与现状依据

借鉴 Roam `context` 与 `docs` 插件：让 Agent 在上下文被压缩、会话变长或跨面板继续任务时，能主动检索本对话更早内容、历史 turn 结论与来源、能力文档，而不是只能依赖压缩摘要或凭记忆回答。

现状与预算硬约束：
- 后端已有 `GET /api/sessions/:id/messages`（游标 `before`/`start_index`）、`get_entries` RPC（append-only session 树）与 `context-export` 能力；材料与研究 ledger 已在 SQLite/ledger 中持久化。
- 当前默认工具只有 10 个且描述字符 4,939、deferred 总字符 11,226、单 deferred 最大 968 字符的硬棘轮。**本阶段不得新增第 11 个常驻/deferred 工具位**；通过扩展现有 deferred 查询工具（`object_search` 或既有查询类工具）的查询参数实现，描述文字在原有字符额度内改写压缩，确保实测字符不升反降或持平。

## 改动与新增文件

| 路径（相对仓库根） | 动作 | 职责与约束 |
|---|---|---|
| `bun-sidecar/src/tools/conversation-search.ts` | 新增（≤450 行） | 会话内历史检索核心函数：按关键词/时间范围/`before` 游标检索 `record.session.messages` 与 `sessionManager` entries（过滤工具大输出噪声，截断单条 ≤800 字符），返回结构化命中 `{ messageIndex, role, snippet, timestamp, sourceRef }` |
| `bun-sidecar/src/tools/capability-tools.ts`（既有 `object_search` 所在文件） | 修改（在既有体量棘轮内） | 扩展 `object_search` 参数支持可选 `kind: "object" | "conversation"`（默认 `"object"` 行为完全不变）与 `cursor`/`limit`；描述字符净增量 ≤0（改写精简现有描述） |
| `bun-sidecar/src/tools/descriptor.ts` / `result-projection.ts`（仅在需要时） | 小改 | 确保会话检索结果通过 `projectToolResult` 体量预算截断，且 `details` 保留 `sourceRefs` 与分页游标 |
| `bun-sidecar/src/tools/material-research.ts` 或研究 ledger 模块 | 小改 | 研究记录回执统一带 `researchId` 与 `sourceRefs`；检索命中研究记录时可直接关联已入库 `materialIds`（优先复用已有材料而非重复下载网页） |
| `bun-sidecar/tests/conversation-search.test.ts` | 新增测试文件 | 检索相关性、游标分页、会话隔离、敏感大 base64 块过滤、空结果与越界 `limit` 钳制测试 |

## 接口设计

```ts
// 复用既有 deferred 工具 object_search 的扩展参数（不新增工具位）：
interface ObjectSearchExtendedParams {
  query: string
  kind?: "object" | "conversation" // 默认 "object"
  types?: string[]                 // kind="object" 时原有类型过滤
  cursor?: number                  // kind="conversation" 时的 before 下标游标
  limit?: number                   // 默认 5，最大 10，受工具 resultBudget 约束
}
// 命中 conversation 时返回（紧凑 JSON，受 descriptor.resultBudget 约束）：
interface ConversationSearchResult {
  ok: true
  kind: "conversation"
  query: string
  items: Array<{ index: number; role: string; snippet: string; timestamp?: number }>
  nextCursor: number | null
  totalScanned: number
}
```

工具描述预算写法约束：
- 新增参数描述字数必须≤删除/精简原描述冗余字数后的余量；交付前必须实跑 `node scripts/check-token-budget.mjs`，输出 13 项全 PASS 截图/文本入证据，绝不允许通过放宽 `scripts/token-budget-baseline.json` 过关。
- 自主使用引导优先放进 deferred 工具描述精简提示（如「查早期对话传 kind=conversation」）和既有 skill 文档正文，不追加系统提示词长度（`systemPrompt.chars ≤4700`）。

## 迁移策略

- 参数 `kind` 缺省为 `"object"`，不传新参数的现有调用 100% 兼容，无需行为开关；如验证中需要紧急停用，可用 `MAXMA_CONVERSATION_SEARCH=off`（默认 `on`）让 `kind="conversation"` 返回结构化不可用提示（`failureKind: "unavailable"`）而不抛异常。
- 只读检索不修改 `session.messages` 或 session JSONL，天然无数据迁移与回滚副作用。
- 多进程模式（R19 `process`）：`object_search` 在 Worker 进程内执行时直接读该 Worker 自己的 `record.session.messages`，跨进程无共享内存访问问题；Worker 未加载历史时先经 `ensureLiveSession` 恢复。

## 预算影响

- 工具总数 10、默认描述 4,939、deferred 总字符 ≤11,226、单 deferred 最大 ≤968、系统提示 ≤4,700 全部持平或下降；类型债 0；新文件 ≤800 行。

## 验收标准

- [x] `conversation-search.test.ts` 覆盖：关键词命中早期对话、游标向前翻页不重复、只检索本 `sessionId`（两会话构造同关键词不串结果）、大 base64 图片块不进入 snippet、压缩/compaction entry 处理符合真实引擎结构。
- [x] `object_search` 默认 `kind` 不传时结果与改造前完全一致（原测试全过）；`MAXMA_CONVERSATION_SEARCH=off` 时优雅降级返回结构化失败且不抛异常。
- [x] `node scripts/check-token-budget.mjs` 实测 13 项全过，且 `tool.count=10`、默认与 deferred 描述总字符、系统提示词字符**不大于** 4,939 / 11,226 / 4,700 基线。
- [x] 真实模型长会话端到端（真实 Electron，不手动调工具）：向会话塞入足够长度对话触发早期信息远离上下文窗口（或显式压缩上下文后），提问依赖第 1–2 轮细节的问题，观测模型自主调用 `object_search(kind="conversation")` 找到早期事实并在最终回答中答对关键值；记录 `runId` 与工具调用轨迹（`agent_runs` 中该工具 run 记录存在且 `state='succeeded'`）。
- [x] 材料优先研究联动实测：追问之前研究过的来源细节时，Agent 优先经材料/对象检索拿到已有 `materialIds` 与来源，不重复抓取已缓存网页；打包安装包内复验主路径。
- [x] `bash scripts/verify-all-gates.sh` 全过，CORE/DEBT 覆盖率检查不受影响（新代码不在 `kernel/` 或已正确归类）。

## 证据记录

- **单测与兼容回滚**：`conversation-search.test.ts` `14 pass / 0 fail`（关键词命中、游标翻页不重复、同关键词跨会话隔离、大 base64 不进 snippet、compaction entry 处理），新增 `conversation-search-compaction.test.ts` `2 pass`（压缩后分支完整时间线可检索早期事实）；不传 `kind` 默认行为原测试全过，`MAXMA_CONVERSATION_SEARCH=off` 优雅返回结构化失败不抛异常。检索经 `getSessionTimeline` 覆盖完整分支并过滤工具回显噪声。
- **token 预算 13 项实测**（`node scripts/check-token-budget.mjs` exit 0）：`tool.count=10`、`tool.totalChars=4939`、`tool.maxToolChars=901`、`tool.maxDescriptionChars=167`、`tool.deferredChars=11224`（≤11226）、`tool.deferredMaxToolChars=968`、`systemPrompt.chars=4700`、`injection.contextItems=20`、`injection.contextTextChars=8000`、`injection.annotationCommentChars=2000`、`injection.annotationQuoteChars=4000`、`injection.evolutionRules=3`、`injection.evolutionContextChars=900`（复用 `object_search`，工具位 0 增长）。
- **正式 ZIP 真模型端到端**：`bun run scripts/verify-conversation-search-r22.mjs --packaged D:\Maxma\MaxmaHere\artifacts\pkg-unzip-final` 退出码 `0`，**8/8 PASS（`ok=true failures=0`）**（报告 `artifacts/r22-packaged-final-report.json`，日志 `artifacts/pkg-final-r22.log`）。第 1–2 轮写入事实后真实压缩（`compactionCount=1`）并重启 Electron，模型未手动调工具而自主执行 `tool_search` + 2 次 `object_search(kind="conversation")`，query 分别为 `{"kind":"conversation","limit":20,"query":"极光密钥"}` 与 `{"kind":"conversation","limit":20,"query":"琥珀研究编号"}`；`agent_runs` 两条 run 均 `state="succeeded"`：
  - runId 1：`chat:c145c31d828f485f93c278f8136f63a8:call_00_Fe3EAhlJKnK9iDRTPpC02501`
  - runId 2：`chat:c145c31d828f485f93c278f8136f63a8:call_01_FW6Q1VdFwEOaG5qR1KNq1273`
  - 安装包样本：`sessionId=c145c31d828f485f93c278f8136f63a8`，材料会话 `materialSessionId=347ce261e0e249a0945c2a944afd9227`。最终回答命中「极光密钥代号 **7749**」「琥珀研究编号 **5521**」，真实 Electron 聊天面板 `innerText` 渲染通过（`real_electron_ui_renders_answer=true`）。
- **材料优先联动（安装包内）**：材料 `materialId=mat_my13th6qlmbhou`，模型依次 `tool_search` → `material_list`（`materialIds=["mat_my13th6qlmbhou"]`）→ `material_get`（同 `materialIds`），答对坐标编码与海拔 2846 米；来源本地计数服务器 `sourceHits=0`、`netRunCount=0`（零重抓已缓存网页）。全量门禁全过，新代码不在 `kernel/` 且 CORE/DEBT 覆盖率检查 PASS。正式 ZIP `MaxmaHere-2.8.16-portable-x64.zip`（SHA-256 `8d5f64740f7cec56524cccd18458a7abe3741418cbb18d9982bdb42abd8dfc67`，与 `.sha256` 一致），全新解压目录 `D:\Maxma\MaxmaHere\artifacts\pkg-unzip-final` 直跑 `MaxmaHere.exe`（包内后端 `resources/maxma/bun.exe`、Worker 入口 `resources/maxma/worker-bridge.js` 已验证存在），验收脚本默认清理 `data/`。完整逐条证据另存于 `dev_docs/r18-r23-acceptance-evidence.md`（全量门禁 `bash scripts/verify-all-gates.sh` 最终输出「全部闸门通过」exit 0，日志 `artifacts/verify-all-gates-final.log`：Sidecar 763/0、Backend 827/0、Desktop 23/0、Web 726/0、CORE 56 项 ≥65%、tsc/ESLint/UI 守卫/类型与体量棘轮全 PASS，token 13 项持平）。

---

# R23：远程准入与真实远程运行时

## 阶段跟踪

**状态：** `已完成`  
**完成度：** `100%`  
**依赖：** R17 统一入口、R22  
**目标完成日期：** 待定  
**负责人：** OpenBitFun

## 目标与现状依据

借鉴 Roam 的 `public-address`（Host 准入）与令牌/配对认证模型，把目前的「传输接口预留」升级为真正可从另一台受信任设备调用统一运行时入口的远程能力，同时保持默认仅回环监听的安全姿态。

现状依据：
- [auth.ts](../../bun-backend/src/auth.ts) 只有单一本机 token（SQLite `auth_tokens(id, token)` 存明文 64 字符 hex，`ORDER BY id DESC LIMIT 1` 取最新）；[web/src/lib/runtimeTransport.ts](../../web/src/lib/runtimeTransport.ts) 的 `sendHttp` 已会带 `X-Maxma-Token` 头，`RemoteRuntimeTransport` 要求显式 `http(s)://` baseUrl。
- R17 新增的 `POST /api/runtime/:sessionId/commands` 强制 `requestIsLoopback`（[runtime.ts](../../bun-backend/src/routes/runtime.ts)），非本机调用即使带对 token 也会 403 `LOOPBACK_ONLY`；WebSocket `/ws/chat/:sessionId` 用子协议传 token（`new WebSocket(url, [token])`）。

## 改动与新增文件

| 路径（相对仓库根） | 动作 | 职责与约束 |
|---|---|---|
| `bun-backend/src/services/remote-auth.ts` | 新增（≤500 行） | 设备令牌与配对码存储（新表只存 **SHA-256 哈希**，明文令牌仅签发时返回一次）；字段含 `id, token_hash, label, scopes_json, created_at, expires_at, revoked_at, last_used_at`；一次性配对码（128 bit 随机、5 分钟有效、单次使用）；验证时按哈希查询并更新 `last_used_at`（节流更新） |
| `bun-backend/src/middleware/auth-principal.ts` | 新增（≤350 行） | 解析请求主体 `Principal = { kind: "local" } \| { kind: "remote", deviceId, scopes }`：loopback 来源走既有本机 token 校验；非 loopback 仅在 `remoteAccessEnabled()` 时接受有效设备令牌，并挂载到 Hono context |
| `bun-backend/src/services/public-admission.ts`（或并入 `remote-auth.ts` 控制体量） | 新增（≤300 行） | Host/Origin 准入校验：读取 `MAXMA_ALLOWED_PUBLIC_HOSTS`（逗号分隔主机名，支持带端口匹配规则与默认本地回环 host）；非 loopback 请求若 `Host` 不在允许列表直接拒绝（防伪造 Host 被当作 local） |
| `bun-backend/src/routes/remote-auth.ts` | 新增（≤350 行） | 本机配对管理（loopback + 本机主 token）：`POST /api/remote/pairing-code`（生成一次性配对码）、`GET /api/remote/devices`（列设备，无哈希/明文）、`DELETE /api/remote/devices/:id`（吊销）；非 loopback 设备兑换接口 `POST /api/remote/pair`（凭配对码换设备令牌，限流：单 IP 每分钟 ≤5 次失败） |
| `bun-backend/src/routes/runtime.ts` | 修改 | `/state` 与 `/commands` 从「仅 loopback」改为「本机 Principal 全权限；远程 Principal 按 scope 校验」：`session_state` 需 `runtime:read`，`prompt/steer/cancel/deck_command/canvas_command` 需 `runtime:write`；其他未显式开放的敏感操作（文件、shell、包安装、删除会话）即使持有远程 token 也拒绝（scope 白名单收窄） |
| `bun-backend/src/routes/chat-ws.ts` 与 `ws-registry.ts`（或鉴权处） | 小改 | WS 升级握手支持远程设备令牌鉴权（子协议 token 或 `Authorization: Bearer`），远程连接按 `runtime:read`/`runtime:write` scope 限制可发消息类型；会话隔离仍按 `sessionId` 执行 |
| `web/src/lib/runtimeTransport.ts` | 修改（≤800 行基线内） | `RemoteRuntimeTransport` 增加远程 WS 事件订阅与断线重连（基于 `/api/runtime/:id/events?after=&epoch=` 回放补齐缺口）与 `close()` 清理；六方法 `send` 已走 HTTP 无需改路径，错误透传服务端 `error.code` |
| `web/src/components/settings/`（或诊断抽屉远程区） | 小改（若加 UI 则 ≤200 行增量并过全部 UI 守卫） | 提供「生成配对码 / 查看已配对设备 / 吊销设备」最小入口，放在既有设置面板或诊断抽屉折叠区，不新增工作台 Pane |

## 接口设计

```ts
export type RemoteScope = "runtime:read" | "runtime:write";
export interface RemoteDevice {
  id: string
  label: string
  scopes: RemoteScope[]
  createdAt: number
  expiresAt: number
  revokedAt: number | null
  lastUsedAt: number | null
}
export interface PairExchangeResponse {
  ok: true
  deviceToken: string        // 仅本次返回明文，形如 maxma_rt_<64 hex>
  device: RemoteDevice
}
```

环境配置（默认安全关闭）：
- `MAXMA_REMOTE_ACCESS=off|on`：默认 `off`（非 loopback 一律拒绝，与当前行为一致）。
- `MAXMA_ALLOWED_PUBLIC_HOSTS`：允许的主机名列表（如 `maxma.local:8443,pi.internal`）；未配置时不接受非本机 `Host` 请求（本机直连 `127.0.0.1` 仍按 loopback）。
- `MAXMA_REMOTE_TOKEN_TTL_MS`：默认 30 天；设备令牌只存 SHA-256 哈希，吊销立即生效。

## 迁移策略

1. 默认行为完全不变：`MAXMA_REMOTE_ACCESS=off` 时所有非 loopback 请求照旧拒绝，本机 `requestIsLoopback` 路径与单一 token 兼容测试全部保持。
2. 数据库迁移只增表（`remote_devices` 表与哈希索引）不改动 `auth_tokens` 表；旧 token 继续有效。
3. 远程主体隔离：远程 `deviceToken` **不能**调用 `/api/auth/token` 换取本机全权 token（必须拒绝并审计）；远程 token 不能直接读全局 `providers.yaml` 明文 key 或系统文件。
4. 部署约定文档：只写当前真实规则——推荐反代终止 TLS（Caddy/Nginx 配置示例含 `Host` 与 `Upgrade` 头透传），提醒 HTTP 明文跳只能放在私有网或 WireGuard/SSH 隧道，公网暴露由部署者负责防火墙/访问控制；本阶段不宣称等同于 OS 级网络沙箱。

## 预算影响

- token 预算：零影响（纯后端鉴权与传输层，不动工具 schema 与系统提示）。
- 类型债 0/0，新文件全部 ≤800 行；如新增设置 UI 必须过颜色/间距/排版/对比度/无紫/饱和度守卫。

## 验收标准

- [x] 单测覆盖令牌与配对码全流程：生成配对码 → 兑换设备 token（明文只出现一次）→ 数据库中无明文 token（用查询 SQL 断言库文件/行不含明文子串）→ 过期拒绝 → 吊销立即拒绝 → 错误配对码超 5 次/分钟触发限流 429。
- [x] scope 与权限负向测试：只有 `runtime:read` 的远程 token 调 `session_state` 成功、调 `prompt`/`cancel` 返回 403；带完整远程 token 尝试调用删除会话、文件读取、shell 接口均被拒绝；远程 token 调 `/api/auth/token` 被拒绝。
- [x] Host 准入测试：`MAXMA_REMOTE_ACCESS=on` 下，非 loopback 请求带允许 Host + 有效 token 通过；带未知 `Host`（如伪造 `localhost` 或攻击者域名）拒绝；`MAXMA_REMOTE_ACCESS=off` 下即使 token 有效也拒绝非 loopback。
- [x] `RemoteRuntimeTransport` 单元测试：六方法 + WS 重连事件回放（断线期间产生的事件经 `after`/`epoch` 回放补齐且不乱序）、401/403 错误码透传；浏览器兼容（`WebSocket` 子协议传 token 方式一致）。
- [x] 真实多源地址实测：本机起两个网络命名空间/容器或通过本机局域网 IP（非 `127.0.0.1`）请求打包后端，`RemoteRuntimeTransport` 持配对兑换出的设备 token 完成真实 `prompt` 与 `session_state` 轮询/WS 推送；本机回环无需 token 的既有前端不受影响。
- [x] 审计与诊断实测：远程鉴权失败、scope 越权、配对成功与设备吊销均产生 `audit_log` 记录；吊销后正在进行的远程请求在下一请求即失效。
- [x] 打包 ZIP 在全新解压目录直跑 `MaxmaHere.exe`，验证默认 `off` 时局域网 IP 访问统一命令入口返回 403/拒绝，显式开启 `on` 并完成配对后远程链路可用；`bash scripts/verify-all-gates.sh` 全过、预算持平。

## 证据记录

- **安全负向单测清单**（`bun-backend/tests/remote-auth-r23.test.ts`，`6 pass / 0 fail`，全量 Backend `827 pass / 0 fail`）：
  - 配对码→兑换→SHA-256 哈希落盘（SQL 与库文件字节断言不含明文）→单次使用→过期拒绝→吊销下一请求立即失效；错误配对码 >5 次/分钟触发 HTTP `429`。
  - scope 负向：`runtime:read` 仅可 `session_state`（写消息被禁）；完整远程 token 删会话/文件读取/shell/读配置/`/api/auth/token` 均拒绝。
  - Host 准入：`on` 允许 Host + 有效 token 通过，伪造 `localhost`/攻击者域名拒绝；`off` 有效 token 非 loopback 仍 403。
  - WS 升级主体解析与消息 scope 校验；鉴权失败、越权、配对成功、吊销均落 `audit_log.jsonl` 且不含明文 token/配对码。
- **`RemoteRuntimeTransport` 单测**：`web/tests/remoteRuntimeTransportR23.test.ts` `2 pass / 0 fail`（全量 Web `726 pass / 0 fail`）：六方法、401/403/`error.code` 透传、WS 子协议传 token、断线重连经 `after`/`epoch` 回放补齐缺口且不乱序不重复、`close()` 清理。
- **正式 ZIP 全新解压非 loopback 真机实测**（局域网 IP `10.83.47.132`）：命令 `../bun-sidecar/bun.exe run ../scripts/verify-packaged-r23.mjs --app-dir D:\Maxma\MaxmaHere\artifacts\pkg-unzip-final`（cwd `web`）退出码 `0`，**15/15 PASS `ok=true`**（报告 `artifacts/packaged-r23-report.json`）。样本：`sessionId=1df16bd4b80c4290b32ebebbeec1569a`、`runId=a6796b5a4f3b4239a005e0b36d414ea1`、远程会话 Worker `pid=21748`（删除另一会话 Worker `pid=4088` 后 `aliveAfter=false`）。
  - 默认 `off` 对比回执：局域网 `http://10.83.47.132:<port>` 拒绝连接；`off` 下 LAN 统一命令入口 HTTP `403` `code="LOOPBACK_ONLY"`；显式 `on` 配对 HTTP `200` 后 `RemoteRuntimeTransport` `session_state`/`prompt` 成功、WS 8 事件序号非递减、读到 presence。
  - 安全负向回执：伪造 Host `unknown.attacker.example` / `localhost` 均 `403` `HOST_NOT_ALLOWED`；本机 token 从 LAN 使用 `401`；远程删会话 `403`、shell `403`；吊销后下一请求透传 `REMOTE_TOKEN_REVOKED`。
  - 审计目标：`remote_admission_denied`、`remote_pair_succeeded`、`remote_auth_failed`、`remote_scope_denied`、`remote_device_revoked`（无明文）；应用退出后 Worker `pid=21748` `alive=false`。本机回环无需 token 前端在 `off` 下打包 R16 `16/16` 不受影响。正式 ZIP `MaxmaHere-2.8.16-portable-x64.zip`（SHA-256 `8d5f64740f7cec56524cccd18458a7abe3741418cbb18d9982bdb42abd8dfc67`，与 `.sha256` 一致），全新解压目录 `D:\Maxma\MaxmaHere\artifacts\pkg-unzip-final` 直跑 `MaxmaHere.exe`（包内后端 `resources/maxma/bun.exe`、Worker 入口 `resources/maxma/worker-bridge.js` 已验证存在），验收脚本默认清理 `data/`。完整逐条证据另存于 `dev_docs/r18-r23-acceptance-evidence.md`（全量门禁 `bash scripts/verify-all-gates.sh` 最终输出「全部闸门通过」exit 0，日志 `artifacts/verify-all-gates-final.log`：Sidecar 763/0、Backend 827/0、Desktop 23/0、Web 726/0、CORE 56 项 ≥65%、tsc/ESLint/UI 守卫/类型与体量棘轮全 PASS，token 13 项持平）。

---

# 统一迁移策略跟踪

## 开关汇总与三态行为核对

| 开关 | 引入阶段 | 取值与初始默认 | 目标默认（验收通过后） | 回滚动作 |
|---|---|---|---|---|
| `MAXMA_SESSION_WORKER_MODE` | R19 | `inprocess`（默认）/ `process` | 经确认后切 `process`（单独记录） | 设为 `inprocess` 并在会话空闲后重启后端 |
| `MAXMA_PLUGIN_SDK_STRICT` | R20 | `shadow`（默认）/ `off` / `on` | 内置与受信任生态稳定后切 `on` | 设为 `shadow` 或 `off` |
| `MAXMA_OBJECT_GRAPH` | R12 既有（R21 改默认） | 当前默认 `shadow`（`off`/`shadow`/`on`） | R21 验收后默认改 `on` | 显式设 `shadow` 或 `off` |
| `MAXMA_CONVERSATION_SEARCH` | R22 | `on`（默认）/ `off` | `on` | 设为 `off`，`object_search` 退回纯对象检索 |
| `MAXMA_REMOTE_ACCESS` | R23 | `off`（默认）/ `on` | 保持 `off`（用户按需显式开启） | 设为 `off` 并吊销远程设备令牌 |

## 统一迁移检查项（全部有证据后勾选）

- [x] 每个新开关的三种取值/回退路径都有自动化测试覆盖，不仅测开启态。
- [x] 旧数据与旧库文件原地升级不删表不丢行；新表只增不改旧列语义。
- [x] 进程模式切换与回滚不会留下孤儿 bun 子进程（`taskkill`/优雅退出后 pid 均已退出）。
- [x] 插件严格模式拒绝插件时不影响核心进程与其他健康插件，已打开的用户文档保持可读。
- [x] 对象图默认 `on` 前有 `shadow` 零不一致实测记录，且同事务写入回滚测试通过。
- [x] 远程功能默认关闭，`off` 下安全负向测试与旧行为完全一致；开启后凭据无明文落库。
- [x] 会话删除级联清理新增覆盖：Worker 子进程退出、Worker 内 broker 待定请求清账、远程会话关联撤销（按产品确认范围）。

## 预算变更审批规则与记录

规则：任何阶段若无法在给定 token/类型/体量基线内实现，必须先停止扩大范围并在此表填写申请（旧值、申请新值、原因、等额压缩方案或用户批准记录），**未经用户明确批准不得修改 `scripts/token-budget-baseline.json`、类型预算基线或体量基线文件**。当前无获批变更。

| 日期 | 阶段 | 预算项 | 旧值 | 申请新值 | 原因与压缩方案 | 用户批准记录 | 状态 |
|---|---|---|---:|---:|---|---|---|
| - | - | token/类型/体量基线文件变更申请 | - | - | 本阶段组基线文件零变更（下方两行仅为 R19 A/B 性能容忍审批记录） | - | 无基线变更 |
| 2026-12-24 | R19 | A/B 性能容忍 `idleRssMbPerActiveSession`（非基线文件项） | 2.88 MB（上限 3.17 MB） | 135.445 MB（仅 `process` 模式实测值，不改基线） | 独立 Bun Worker 子进程常驻私有内存约 132 MB/会话，属进程隔离固有代价；默认保持 `inprocess` 不受影响 | 用户决定默认保持 `inprocess`，本项差异不要求消除 | 已说明、待批准 |
| 2026-12-24 | R19 | A/B 性能容忍 `promptRpcAckMsP95`（首 token P95，非基线文件项） | 32.27 ms（上限 35.5 ms） | 49.4 ms（仅 `process` 模式实测值，不改基线） | 跨进程 IPC 转发与首次冷启动拉起 Worker 增加约 17 ms；Pane 切换 P95 16.25ms（+6.21%）在容忍内 | 用户决定默认保持 `inprocess`，本项差异不要求消除 | 已说明、待批准 |

# R18–R23 总验收矩阵

| 能力 | R18 | R19 | R20 | R21 | R22 | R23 |
|---|---:|---:|---:|---:|---:|---:|
| 性能 P95/RSS 基准与 A/B 回归拦截 | ✓ | ✓ |  |  |  |  |
| 变异测试基线与只升不降下限 | ✓ |  |  |  |  |  |
| 每会话独立 Worker 进程与崩溃隔离 |  | ✓ |  |  |  |  |
| Worker 空闲回收、池上限与跨进程面板/审批回执 |  | ✓ |  |  |  |  |
| Supervisor 真实进程健康替代 follower 镜像 |  | ✓ |  |  |  |  |
| 插件只依赖 v1 SDK 契约与越界 import 拦截 |  |  | ✓ |  |  |  |
| 插件目录权限与插件级 secrets 命名空间 |  |  | ✓ |  |  |  |
| `plugin new/check/reload` CLI 与 `testPlugin` 测试辅助 |  |  | ✓ |  |  |  |
| 对象图同事务写入与默认主读 `on` + 一键回滚 |  |  |  | ✓ |  |  |
| 工作台活动对象与选中态 presence 上下文 |  |  |  | ✓ |  |  |
| 会话早期上下文自检索（复用既有工具、预算 0 增长） |  |  |  |  | ✓ |  |
| 材料/来源优先复用与真实模型长会话实测 |  |  |  |  | ✓ |  |
| 配对码/哈希设备令牌/scope/Host 准入与撤销审计 |  |  |  |  |  | ✓ |
| `RemoteRuntimeTransport` 六方法与远程 WS 回放实测 |  |  |  |  |  | ✓ |
| 全部阶段 token/类型/体量棘轮持平 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

# 统一验收命令

以下命令在仓库根 `MaxmaHere/` 下按实际环境执行（`bash` 与 `bun` 路径按本机安装位置指定，`BUN_BIN` 可传给 `verify-all-gates.sh`）：

```text
node scripts/check-token-budget.mjs
node scripts/check-file-size-budget.mjs
node scripts/check-type-budget.mjs
bash scripts/verify-all-gates.sh
```

阶段专项命令索引：

```text
# R18
node scripts/bench/run-bench.mjs
node scripts/bench/compare-bench.mjs <baseline.json> <current.json>
node scripts/bench/mutation-check.mjs

# R19（process 模式真实面板/安装包验收脚本名在实现时确定并回填到证据记录）
bun scripts/verify-session-worker-r19.mjs

# R20
bun scripts/plugin-cli.mjs check <插件目录> --json

# R21 / R22 / R23（脚本路径在实现阶段落盘后补进对应「证据记录」，不得写不存在的命令作为已执行证据）
```

真实面板与安装包验收证据登记格式（每个阶段必须齐全对应项）：
- 测试命令与退出码（`0` 才算通过）。
- 单测通过/失败计数（`pass`/`fail` 明确数字，不得只写「测试过了」）。
- 样本标识：`sessionId`、`runId`/`turnId`、`objectId`/`deckId`、涉及进程的真实 `pid`。
- 回执关键字段：`ok`、`revision`、`changed`、`materialIds`/`sourceRefs`、冲突时的 `currentRevision` 与 `reason`。
- 打包安装包证据：正式 ZIP 文件名、SHA-256、解压全新目录路径（临时目录）、包内后端可执行文件路径验证、是否保留 `data/`（默认验收脚本清理）。

# 变更记录

| 日期 | 阶段 | 变更 | 记录人 | 证据 |
|---|---|---|---|---|
| 2026-12-24 | R18–R23 立项 | 基于 R11–R17 落地结果与 Roam 架构复盘，建立 R18–R23 深度借鉴方案：R18 基准与变异测试、R19 会话级 Worker 独立进程、R20 插件 v1 契约与工具链、R21 对象图主读源与活对象上下文、R22 上下文自检索（零 token 增量）、R23 远程准入与真实远程运行时；登记全部迁移开关、回滚路径、预算基线与验收矩阵 | OpenBitFun | 本文件；引用源码事实已核查（`session-bridge.ts` 生产未接入、`main.cjs` followers 配置、`graph-mode.ts` 默认 `shadow`、`auth.ts` 单 token、`runtime.ts` loopback 限制、R15 基准阈值脚本） |
| 2026-12-24 | R18–R23 | 回填台账状态、复选框与各阶段证据记录：R18/R20/R21/R22/R23 标记已完成（100%），R19 因 A/B 首 token P95（32.27→49.4ms）与单会话空闲 RSS（2.88→135.445MB）超出 10% 容忍标为进行中（88%），两项状态「已说明、待批准」，A/B 复选框保持 `[ ]`；用户确认 `MAXMA_SESSION_WORKER_MODE` 默认保持 `inprocess`；全量门禁 `verify-all-gates.sh` 全部通过（exit 0），正式 ZIP `MaxmaHere-2.8.16-portable-x64.zip`（SHA-256 `8d5f6474…8dfc67`）全新解压实测 R16 默认/process 各 16/16、R23 15/15、R22 8/8 全过 | OpenBitFun | `dev_docs/r18-r23-acceptance-evidence.md`；各阶段「证据记录」；`artifacts/verify-all-gates-final.log`、`artifacts/packaged-r23-report.json`、`artifacts/r22-packaged-final-report.json` |
