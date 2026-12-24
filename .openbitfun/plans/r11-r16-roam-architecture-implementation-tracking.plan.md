---
name: R11-R16 Roam 架构实施跟踪计划
overview: 将已确认的 Maxma R11–R16 方案整理为可追踪的实施文档，保留阶段目标、接口设计、改动文件、迁移策略、验收标准和预算影响，并补充状态、依赖、证据与交付记录字段。
---

# R11-R16 Roam 架构实施跟踪计划

## 文档用途

本文件是 R11–R16 的实施跟踪台账。方案主体保持已确认版本；新增的状态、进度、证据、风险和预算记录用于推进与验收。

**当前总状态：** `已完成`

**状态枚举：**

- `未开始`：尚未进入实现。
- `进行中`：已有实现工作，但阶段验收尚未完成。
- `阻塞`：存在未解决的依赖、决策或技术问题。
- `待验收`：实现完成，等待定向测试、真实面板或预算闸门验收。
- `已完成`：验收标准全部满足，证据已登记。
- `延期`：阶段范围或排期经确认调整。

**进度规则：**

- 复选框只表示可验证的工作项，不表示口头承诺。
- 每个完成项必须填写证据：文件、测试命令、测试结果、真实面板回执或截图标识。
- 任何预算变化必须登记旧值、新值、原因、压缩方案和批准记录。
- 阶段完成前不得删除旧链路；迁移必须按影子模式、双写、切换读取、清理旧写入的顺序推进。

## 总体架构目标

```text
Maxma Desktop
      │
      ▼
Maxma Runtime / Control Plane
      │
 ┌────┼─────────┬─────────┐
 ▼    ▼         ▼         ▼
会话 Worker  对象存储  运行任务  外部能力
      │
      ├── 对话
      ├── 材料
      ├── 研究
      ├── 演示
      ├── 画布
      ├── 任务
      └── 经验记忆
```

Maxma 当前已经具备若干 Roam 式基础：

- `session-lifecycle.ts`、`session-rpc.ts`、`session-rehydrate.ts` 已具备会话运行时基础。
- `doc-store.ts` 已具备演示和画布的统一文档事实源。
- `material-research.ts` 已经实现“先查材料，资料不足再联网”的研究逻辑。
- `tools.ts` 已经有 deferred 工具机制。
- `turn-metrics.ts` 已经有回合级工具统计。
- `WorkbenchHost.tsx` 已经具备 Pane 注册、懒加载、会话级 tab 和浮动面板机制。

R11–R16 的核心不是新建一套平行架构，而是把现有的专用链路收敛为：

```text
统一 Runtime
→ 统一对象与事件
→ 统一研究与产物关系
→ Agent 能力发现
→ 工作台运行态与可观测性
→ 插件化和远程就绪
```

## 总进度看板

| 阶段 | 主题 | 状态 | 依赖 | 完成度 | 负责人 | 目标完成日期 | 验收证据 |
|---|---|---|---|---:|---|---|---|
| R11 | 统一会话 Runtime | 已完成 | 无 | 100% | OpenBitFun | 2026-12-23 | Runtime Registry、REST/WS、重连与真实进程重启回执、真实演示/画布面板切换验收、统一状态徽标、定向测试与预算检查 |
| R12 | 统一对象、运行任务和事件协议 | 已完成 | R11 基础接口 | 100% | Codex | 2026-12-24 | 对象图、AgentRun、WS/REST 回执、旧存储回退、会话级清理、真实 Electron 工作台验收、跨端测试与预算检查 |
| R13 | 研究、材料和产物对象图 | 已完成 | R11、R12 | 100% | OpenBitFun | 2026-12-23 | 真实模型演示/画布材料优先对话、公网图片全链路、R13 专项与默认 Electron 回归、Sidecar 132 项测试与预算检查通过 |
| R14 | 能力发现与 Agent 自主工作协议 | 已完成 | R12、R13 的对象和运行状态 | 100% | OpenBitFun | 2026-12-24 | 统一 Capability 注册表与生成对账、4 个 deferred 查询工具、统一失败分类与失败 run 回执、真实 Electron 模型端到端验收、Sidecar 674/Web 686/后端全量定向测试与预算检查 |
| R15 | 工作台宿主、运行态和性能治理 | 已完成 | R11、R12 | 100% | OpenBitFun | 2026-12-24 | 统一 RuntimeStatusStrip、runtimeRuns store、事件缓冲合并、诊断抽屉、懒挂载/memo/context 隔离、v3 sessionTabs 持久化、真机性能与 WS 重连验收、P1 回归与 Web 705 单测通过 |
| R16 | 插件化边界、Supervisor 和远程就绪 | 已完成 | R11–R15 核心协议 | 100% | OpenBitFun | 2026-12-24 | 9 内置与受信任目录插件统一注册、声明越界拒绝与失败隔离、启停联动工具/Pane/对象/文档/能力、Supervisor 自动退避重启与四类进程健康、四种 RuntimeTransport、真实 Electron 端到端 25 项与 P1 回归通过、预算持平 |

## 跨阶段交付清单

- [x] 统一 Runtime 状态和事件协议落地。
- [x] 统一对象、对象关系和 Agent Run 落地。
- [x] 材料、研究、演示和画布形成可追溯对象图。
- [x] Agent 可以发现能力、对象和运行状态。
- [x] 工作台显示运行态和同步状态，且不造成结构拥挤。
- [x] 内置能力通过插件注册表注册。
- [x] Backend、Sidecar、Browser Bridge 和 Worker 具备 Supervisor 级恢复能力。
- [x] 全部阶段不突破 token、文件体量和类型检查棘轮。
- [x] 所有会话删除清理链路通过真实数据库和面板验证。

> 收尾证据：跨阶段各项对应 `bun-backend/tests/session-runtime*.test.ts`、`bun-sidecar/tests/plugin-registry.test.ts`、`bun-backend/tests/plugin-registry-r16.test.ts`、`bun-backend/tests/runtime-supervisor.test.ts`、R12/R13 对象图与研究测试；官方 `bash scripts/verify-all-gates.sh` 27 项全过（token/体量/类型棘轮全持平）；真实安装包与开发态 Electron 删除会话实测见文末「收尾核查与打包实测证据（2026-12-24）」。

---

# R11：统一会话 Runtime

## 阶段跟踪

**状态：** `已完成`  
**负责人：** OpenBitFun  
**目标完成日期：** 2026-12-23  
**前置条件：** 无  
**当前阻塞：** 无；全量后端 763 项中 760 项通过，剩余 3 项为既有工具数量断言偏差（31 vs 30），不涉及 Runtime  
**阶段完成证据：** `bun-backend/tests/session-runtime.test.ts`、`bun-backend/tests/session-runtime-integration.test.ts`（真实 Bun HTTP/WS、断开重连、跨进程重启）；`web/tests/sessionRuntime.test.ts`、`web/tests/runtimeStatus.test.ts`、工作台面板与 UI 状态回归 21/21；Web `bun run typecheck`；Backend `bunx tsc --noEmit`；token/file/type budget；`git diff --check`；真实浏览器完成工作台标题栏状态显示、演示↔画布切换、WS 断开进入“重连中”并恢复到“已就绪”验收。实际落地包含 Backend Runtime Registry/REST/WS 旁路元数据、会话删除清理、Web Runtime API/store/重连恢复、回放失败回执和 WS 契约文档。

### 工作项

- [x] 建立 `SessionRuntime` 逻辑边界。
- [x] 为每个会话维护运行状态、心跳、事件序列和错误状态；现有 prompt 队列保持为唯一回合队列。
- [x] 事件缓存同时受事件数量、单事件 payload 和总字节上限约束。
- [x] 统一 prompt、steer、cancel、session state、deck/canvas command 的运行时入口（后续统一入口阶段，即 R17）。

> R17 已完成并验收：统一入口 `RuntimeCommandEntry.execute` 与 `POST /api/runtime/:sessionId/commands` 已落地，见文末「R17：统一运行时入口」小节。
- [x] 生成带 `sessionId`、`runId`、`seq`、`eventId`、`protocolVersion` 的事件信封。
- [x] 实现 WebSocket 重连后的快照和序列恢复。
- [x] 实现不可捕获 RPC/恢复异常的 `failed` 状态记录；业务级 `sendError` 不误标健康会话，恢复由现有会话复活链路承接。
- [x] 保持旧 RPC 和旧客户端事件兼容。

## 目标

建立 Maxma 的统一运行时边界，使桌面端、后端、Sidecar 和各个面板都围绕统一的 Session Runtime 工作。

R11 不立即强制把每个会话拆成独立 OS 进程，而是分两步：

1. 先建立逻辑上的 Runtime / Worker 抽象。
2. 后续根据稳定性和性能需要，把会话 Worker 迁移为独立进程。

这样可以避免一次性重写现有 `PiSessionRecord`、WebSocket 和 RPC 链路。

## 核心接口

```ts
export type SessionRuntimeStatus =
  | 'starting'
  | 'ready'
  | 'busy'
  | 'waiting_user'
  | 'recovering'
  | 'failed'
  | 'stopped'

export interface SessionRuntimeSnapshot {
  sessionId: string
  status: SessionRuntimeStatus
  workerId: string
  cwd: string
  protocolVersion: number
  revision: number
  activeRunIds: string[]
  lastHeartbeatAt: number
  lastError?: {
    code: string
    message: string
    retryable: boolean
  }
}
```

```ts
export interface RuntimeEventEnvelope<T = unknown> {
  protocolVersion: number
  eventId: string
  sessionId: string
  runId?: string
  seq: number
  type: string
  emittedAt: number
  payload: T
}
```

```ts
export interface SessionRuntime {
  getSnapshot(sessionId: string): Promise<SessionRuntimeSnapshot>
  ensureStarted(sessionId: string): Promise<SessionRuntimeSnapshot>
  stop(sessionId: string): Promise<void>
  restart(sessionId: string): Promise<void>
  send(sessionId: string, method: string, params: unknown): Promise<unknown>
  subscribe(sessionId: string, listener: (event: RuntimeEventEnvelope) => void): () => void
}
```

## 主要改动文件

### Sidecar

- `bun-sidecar/src/kernel/bridge-pi.ts`
- `bun-sidecar/src/kernel/bridge/session-rpc.ts`
- `bun-sidecar/src/kernel/bridge/session-lifecycle.ts`
- `bun-sidecar/src/kernel/bridge/subscribe.ts`
- `bun-sidecar/src/kernel/session-catalog.ts`
- `bun-sidecar/src/kernel/session-diagnostics.ts`
- `bun-sidecar/src/session-bridge.ts`
- `bun-sidecar/src/rpc-types.ts`

新增文件：

- `bun-sidecar/src/runtime/session-runtime.ts`
- `bun-sidecar/src/runtime/runtime-registry.ts`
- `bun-sidecar/src/runtime/runtime-events.ts`
- `bun-sidecar/src/runtime/runtime-health.ts`
- `bun-sidecar/src/runtime/runtime-supervisor.ts`

### Backend

- `bun-backend/src/server.ts`
- `bun-backend/src/app-routes.ts`
- `bun-backend/src/routes/sessions/index.ts`
- `bun-backend/src/routes/sessions/context.ts`
- `bun-backend/src/services/session-rehydrate.ts`

新增文件：

- `bun-backend/src/services/runtime-bridge.ts`
- `bun-backend/src/routes/runtime.ts`

### Web

- `web/src/hooks/chat/sessionConnection.ts`
- `web/src/stores/session.ts`
- `web/src/hooks/sessionAliveCache.ts`

新增文件：

- `web/src/api/runtime.ts`
- `web/src/stores/sessionRuntime.ts`
- `web/src/types/runtime.ts`

### 协议和测试

- `docs/contracts/agent-rpc.md`
- `docs/contracts/ws-events.md`
- `bun-sidecar/tests/bridge-pi-rpc.test.ts`
- `bun-sidecar/tests/session-io-rebind.test.ts`
- `bun-backend/tests/session-resume.test.ts`
- `bun-backend/tests/sessions-2.2e.test.ts`
- `web/tests/sessionRuntime.test.ts`

## 迁移策略

### 阶段 1：影子模式

保留当前 RPC 和 WebSocket 语义，同时在旁路生成：

- `RuntimeEventEnvelope`
- `SessionRuntimeSnapshot`
- `workerId`
- `heartbeat`
- `seq`

旧客户端继续消费旧事件，新客户端可以读取 Runtime 状态。

### 阶段 2：统一入口

把以下调用逐步改为经过 `SessionRuntime`：

- prompt
- steer
- cancel
- get session state
- get session stats
- deck/canvas command
- runbook 更新
- session delete

### 阶段 3：故障隔离

首先实现逻辑隔离：

- 每个会话独立队列。
- 每个会话独立运行状态。
- 每个会话独立错误和重试状态。
- 一个会话失败不影响其他会话。

只有在这一步稳定后，才考虑每个会话独立进程。

## 验收标准

- [x] 两个会话的 Runtime 注册表、事件缓存和 REST 读取按 `sessionId` 隔离；现有 WS 多连接测试保持通过。
- [x] WebSocket 重连后可以通过 `revision`/`seq` 快照和事件回放恢复 Runtime 状态。
- [x] 会话 RPC 失败后快照记录 `failed` 和可重试错误；恢复继续复用现有会话复活链路。
- [x] 用户可以取消正在运行的 prompt、bash、研究和文档任务（沿用现有 RPC，本阶段未统一入口）。
- [x] 切换面板不会中断会话运行；真实浏览器完成演示↔画布切换，Runtime 状态徽标保持同一会话回执，非当前面板通过 CSS 隐藏并保活。
- [x] 重启 Maxma 后，已持久化会话可以重新接回（真实 Bun 子进程重启集成测试通过；Runtime epoch 变化后从零回放）。
- [x] 现有旧版客户端事件仍然可用（真实 ping/pong 与旧 `{type,payload}` 帧测试通过）。

> 取消项收尾证据（沿用现有 RPC，未新建统一入口）：prompt 走 `cancel` RPC（`rpcCancel` 调 `session.abort()` 并取消材料任务、deck/canvas broker 待定请求与活动 `agent_runs`，`bun-sidecar/tests/research-cancel-receipt.test.ts`），bash 走 `abort_bash` RPC（`bun-sidecar/tests/kernel-bridge.test.ts` 用例通过），研究任务取消经 `cancelSessionMaterialJobs` abort `AbortSignal` 并返回 `RESEARCH_CANCELLED` 回执（同测试文件 mock fetch 验证），文档命令任务经 `deckCommandBroker.cancelSession` / `canvasCommandBroker.cancelSession` 收尾。
- [x] 不新增第二套会话状态机。
- [x] 真实 Bun HTTP/WS 集成、断开重连、序列回放、删除清理和跨进程恢复测试通过。

## 预算影响

模型上下文预算：

- 常驻工具数：保持 `10`。
- 常驻工具总字符：不得超过 `4939`。
- 系统提示词：不得超过 `4708`。
- 不向模型注入 Runtime 心跳和诊断信息。

运行时预算：

- 心跳只进入 Runtime 状态，不进入对话上下文。
- 单事件 payload 上限为 4 KiB，单会话 Runtime 事件缓存最多 256 条且总缓存不超过 512 KiB。
- 每个会话的事件积压必须有界。
- 默认只保留最近运行状态，详细日志落盘而不进入模型。

**预算记录：**

| 指标 | 阶段前 | 阶段后 | 变化原因 | 验证命令 | 证据 |
|---|---:|---:|---|---|---|
| tool.count | 10 | 10 | Runtime API 不作为 Agent 常驻工具 | `node scripts/check-token-budget.mjs` | 通过：工具 10 个 |
| tool.totalChars | 4939 | 4939 | 不向模型注入 Runtime 数据 | 同上 | 通过：4,939 字符 |
| systemPrompt.chars | 4708 | 4708 | Runtime 状态只进入前后端 store | 同上 | 通过：4,708 字符 |

---

# R12：统一对象、运行任务和事件协议

## 阶段跟踪

**状态：** `已完成`  
**负责人：** Codex  
**目标完成日期：** 2026-12-24  
**前置条件：** R11 基础接口  
**当前阻塞：** 无  
**阶段完成证据：** `bun test`：Sidecar R12 定向 33 pass；Web 定向 23 pass；Backend runtime/session 定向 15 pass；`bunx tsc --noEmit`（Backend/Sidecar）与 `bun run typecheck`（Web）通过；`bunx vite build` 通过；`bun scripts/verify-ui-workbench.mjs` 真实 Electron/HTTP/WS 工作台验收通过：演示和画布都实际写入并复用同一 `materialId`，图片元素同时保留 `materialId`/`assetId`，任务中心显示两个创作 runbook 各 1 条研究记录和 1 份引用材料；材料面板、面板切换、纯 Web 回退均通过；三个预算脚本通过。

**阶段未解决问题：** 无。Windows 临时目录清理已改为关闭 Agent Store 数据库后进行异步重试，`session-resume.test.ts` 删除清理回归已通过。

### 工作项

- [x] 定义 `MaxmaObject`、`SourceRef`、`ObjectLink`、`AgentRun`。
- [x] 建立对象索引和运行任务存储。
- [x] 为 Material、Deck、Canvas、Runbook、Memory 提供适配器。
- [x] 统一工具结果中的对象摘要、`runId` 和 `materialIds`。
- [x] 实现幂等事件和对象关系写入。
- [x] 建立会话删除级联的对象清理入口。
- [x] 保持旧数据库、IndexedDB 和现有 API 兼容。

## 目标

把材料、研究、演示、画布、任务和经验记忆从“各自有一套状态”提升为统一对象模型。

Roam 的 `things` 模型值得借鉴，但 Maxma 不需要马上引入复杂权限体系。R12 先完成对象身份、来源、版本和关系。

## 核心对象接口

```ts
export interface MaxmaObject {
  id: string
  type:
    | 'material'
    | 'research'
    | 'deck'
    | 'canvas'
    | 'task'
    | 'memory'
    | 'file'
  sessionId: string
  projectId?: string
  title: string
  revision: number
  createdAt: number
  updatedAt: number
  createdBy: 'user' | 'agent' | 'system'
  status?: string
}
```

```ts
export interface SourceRef {
  kind: 'url' | 'file' | 'session' | 'message' | 'material' | 'object'
  value: string
  title?: string
  retrievedAt?: number
  trust?: 'user' | 'verified' | 'unverified'
}
```

```ts
export interface ObjectLink {
  id: string
  sessionId: string
  fromId: string
  fromType: string
  toId: string
  toType: string
  relation:
    | 'derived_from'
    | 'uses_material'
    | 'produced_by'
    | 'reviewed_by'
    | 'supersedes'
    | 'related_to'
  createdAt: number
  runId?: string
}
```

```ts
export type AgentRunStatus =
  | 'queued'
  | 'running'
  | 'waiting_network'
  | 'waiting_user'
  | 'committing'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export interface AgentRun {
  runId: string
  sessionId: string
  kind: 'research' | 'deck' | 'canvas' | 'memory' | 'export' | 'sync'
  status: AgentRunStatus
  startedAt: number
  updatedAt: number
  progress?: {
    current: number
    total?: number
    label: string
  }
  inputRevision?: number
  outputRevision?: number
  materialIds: string[]
  objectIds: string[]
  error?: {
    code: string
    message: string
    retryable: boolean
  }
}
```

## 主要改动文件

新增：

- `bun-sidecar/src/contracts/maxma-object.ts`
- `bun-sidecar/src/contracts/source-ref.ts`
- `bun-sidecar/src/contracts/object-link.ts`
- `bun-sidecar/src/contracts/agent-run.ts`
- `bun-sidecar/src/runtime/run-registry.ts`
- `bun-sidecar/src/store/object-store.ts`
- `bun-sidecar/src/store/run-store.ts`

修改：

- `bun-sidecar/src/kernel/events.ts`
- `bun-sidecar/src/kernel/bridge/subscribe.ts`
- `bun-sidecar/src/tools/descriptor.ts`
- `bun-sidecar/src/store/agent-store.ts`
- `bun-sidecar/src/store/doc-store.ts`
- `bun-backend/src/app-routes.ts`
- `bun-backend/src/routes/capabilities.ts`
- `web/src/types/workbench.ts`
- `web/src/types/assets.ts`
- `web/src/types/deck.ts`
- `web/src/types/designCanvas.ts`
- `web/src/stores/taskRunbooks.ts`

新增测试：

- `bun-sidecar/tests/object-store.test.ts`
- `bun-sidecar/tests/run-store.test.ts`
- `bun-sidecar/tests/runtime-events.test.ts`
- `web/tests/objectRefs.test.ts`
- `web/tests/runReceipt.test.ts`

## 迁移策略

不立刻替换现有数据库结构。

### 第一阶段：适配器

为现有对象增加统一视图：

- Material → `MaxmaObject`
- DeckDoc → `MaxmaObject`
- Canvas Project → `MaxmaObject`
- Runbook → `AgentRun`
- Experience Memory → `MaxmaObject`

保留原有表和 IndexedDB。

### 第二阶段：双写

在现有操作成功后写入：

- object index
- object links
- agent run receipt

旧数据仍然从原表读取。

### 第三阶段：统一读取

新面板和 Agent 优先读取统一对象索引；如果对象索引没有数据，再回退旧存储。

### 第四阶段：清理旧重复状态

只有经过真实面板、双窗口、revision 冲突和会话删除验证后，才清理重复的影子状态。

## 验收标准

- [x] 材料、研究、演示、画布、任务可以使用同一套对象引用。
- [x] 每一次 Agent 操作都有 `runId`。
- [x] 同一事件重复投递不会重复写入对象关系。
- [x] `revision` 冲突仍然返回明确的当前版本。
- [x] 对象关系可以回答：
  - [x] 这页演示使用了哪些材料？
  - [x] 这张画布来自哪次研究？
  - [x] 这条研究记录产生了哪些材料？
  - [x] 哪次任务修改了当前文档？
- [x] 会话删除时所有对象、运行记录和关系一并清理。
- [x] 旧 IndexedDB、旧 deck snapshot 和旧 canvas fallback 仍可读取。

## 预算影响

- 对象索引和事件关系不进入模型上下文。
- 不新增常驻工具。
- 工具结果只返回对象摘要和 ID，不返回完整正文。
- 单次对象列表结果建议限制在 `50` 条以内。
- 单次对象详情只按需读取，默认不超过 `8,000` 字符。
- token baseline 不升。

**预算记录：**

| 指标 | 阶段前 | 阶段后 | 变化原因 | 验证命令 | 证据 |
|---|---:|---:|---|---|---|
| tool.count | 10 | 10 | 不增加常驻工具 | `node scripts/check-token-budget.mjs` | 预算脚本通过，工具 10 个 |
| tool.totalChars | 4939 | 4939 | 不增加工具描述 | 同上 | 预算脚本通过，4,939 字符 |
| tool.deferredChars | 11770 | 11770 | 只返回对象摘要和 ID，未新增常驻工具 | 同上 | 基线未变化；脚本未单独打印该字段，按工具集合核对 |

---

# R13：研究、材料和产物对象图

## 阶段跟踪

**状态：** `已完成`  
**负责人：** OpenBitFun  
**目标完成日期：** 2026-12-23  
**前置条件：** R11、R12  
**当前阻塞：** 无  
**阶段完成证据：** `bun scripts/verify-model-material-flow.mjs` 真实模型对话闭环验收与 `bun scripts/verify-ui-workbench.mjs`、`bun scripts/verify-ui-workbench.mjs --r13` 两组 Electron 回归均以退出码 0 通过，渲染控制台无错误；Web 全量 685 项、Sidecar 定向 132 项、Backend 定向与进程集成 37 项通过；构建、文件体量、类型与 token 预算检查通过（deferred 11,751 ≤ 11,770）。

### 工作项

- [x] 研究开始前查询当前会话材料。
- [x] 资料不足时才联网研究。
- [x] 网页摘录、截图和图片按来源写入材料库。
- [x] 研究结果生成 `researchId`、`materialIds` 和 `runId`。
- [x] Deck 和 Canvas 产物写入研究关系和材料关系。
- [x] Deck 统一接入 `/api/docs/deck`，IndexedDB 保留为离线缓存。
- [x] 补齐 decks、session_decks、research、runs 和 object links 的会话删除清理。
- [x] 真实演示、画布、双窗口、冲突和导出路径完成回归。
- [x] 真实模型在演示和画布面板对话中先查当前会话材料、有缺口才联网，并跨面板复用同一 `materialId`。
- [x] 公网图片完成搜索、保留作者/许可/来源页入库、通过 `materialId` 被演示和画布复用的真实链路验收。

## 目标

将 Maxma 当前已经实现的材料优先研究能力升级为完整闭环：

```text
当前材料
   ↓
材料缺口判断
   ↓
联网研究
   ↓
材料入库
   ↓
研究记录
   ↓
演示 / 画布 / 文档
   ↓
审阅和导出
```

重点解决当前最大的结构问题：

- `/api/docs` 已存在，但实际主要由画布消费。
- Deck 仍有 IndexedDB、deck snapshot、WS push 和后端存储多条路径。
- `researchMaterialIds`、`materialId`、`assetId` 和 `sourceKey` 之间缺少统一关系。
- 会话删除目前主要清理材料和 docs，Deck 影子数据仍需要补齐。

## 主要接口

```ts
export interface ResearchRequest {
  sessionId: string
  task: string
  needs: string[]
  includeImages?: boolean
  imageQuery?: string
  imageCount?: number
  sourcePolicy?: {
    allowWeb: boolean
    allowUserMaterials: boolean
    requireVerifiedSource: boolean
  }
}
```

```ts
export interface ResearchResult {
  runId: string
  researchId: string
  status: 'reused' | 'researched' | 'partial' | 'failed'
  matchedMaterialIds: string[]
  addedMaterialIds: string[]
  findings: Array<{
    question: string
    finding: string
    source: SourceRef
    materialIds: string[]
  }>
  gaps: string[]
}
```

```ts
export interface ArtifactManifest {
  objectId: string
  objectType: 'deck' | 'canvas'
  revision: number
  researchId?: string
  materialIds: string[]
  sourceRefs: SourceRef[]
  runId: string
  reviewed: boolean
}
```

## 主要改动文件

### Sidecar

- `bun-sidecar/src/tools/material-research.ts`
- `bun-sidecar/src/tools/material-research-ledger.ts`
- `bun-sidecar/src/tools/material.ts`
- `bun-sidecar/src/store/agent-store.ts`
- `bun-sidecar/src/store/doc-store.ts`
- `bun-sidecar/src/tools/deck.ts`
- `bun-sidecar/src/tools/canvas.ts`
- `bun-sidecar/src/deck/headless.ts`
- `bun-sidecar/src/canvas/headless.ts`

新增：

- `bun-sidecar/src/store/object-store.ts`
- `bun-sidecar/src/tools/research-record.ts`
- `bun-sidecar/src/tools/artifact-manifest.ts`

### Backend

- `bun-backend/src/routes/docs.ts`
- `bun-backend/src/routes/materials.ts`
- `bun-backend/src/routes/decks.ts`
- `bun-backend/src/routes/sessions/register-introspection.ts`
- `bun-backend/src/app-routes.ts`

新增：

- `bun-backend/src/routes/objects.ts`
- `bun-backend/src/routes/research.ts`
- `bun-backend/src/services/session-cleanup.ts`

### Web

- `web/src/api/docs.ts`
- `web/src/api/materials.ts`
- `web/src/components/workbench/deck/useDeck.ts`
- `web/src/lib/deckStorage.ts`
- `web/src/components/workbench/design/designCanvasStorage.ts`
- `web/src/stores/taskRunbooks.ts`
- `web/src/components/workbench/MaterialsPane.tsx`
- `web/src/components/workbench/TaskRunbookCard.tsx`

## Deck 存储迁移方案

当前 Deck 需要重点治理。

### 迁移阶段

1. Deck 继续从 IndexedDB 读取，保证启动速度。
2. 每次成功保存后同时写 `/api/docs/deck`。
3. 统一文档服务成为后台事实源。
4. IndexedDB 作为离线缓存。
5. 远程 patch 只修改当前 revision，不再额外创建一套影子文档。
6. 经过稳定期后，`agent-store` 中的旧 Deck snapshot 降级为兼容恢复数据。

### 读取优先级

```text
当前内存状态
→ 本地 IndexedDB
→ /api/docs/deck
→ 旧 deck snapshot
```

### 写入优先级

```text
用户 / Agent 修改
→ 本地乐观更新
→ /api/docs/deck
→ WS patch / sync receipt
→ 更新 IndexedDB 缓存
```

如果服务不可用：

- 保留本地修改。
- 标记为 `pending_sync`。
- 恢复连接后重放。
- revision 冲突时不覆盖用户版本。

## 会话删除清理

`dropSessionMaterials()` 应升级为统一清理器，至少清理：

- materials
- docs
- decks
- session_decks
- object links
- research records
- run records
- task receipts
- 经验记忆中属于该会话的临时记录
- IndexedDB 的会话缓存通知

注意 `agent-store.db` 当前没有完整版本迁移系统，新增字段必须显式执行：

```sql
CREATE TABLE IF NOT EXISTS ...
ALTER TABLE ... ADD COLUMN ...
```

并且要避免破坏 Windows 下的 SQLite 句柄约束。

## 验收标准

- [x] Agent 做演示或画布时，首先查询当前会话材料。
- [x] 有资料缺口时才联网。
- [x] 网页摘录、截图和图片都写入材料库。
- [x] 研究记录自动写入演示和画布 runbook。
- [x] 后续 deck/canvas 操作只使用返回的 `materialId`。
- [x] Deck 和 Canvas 的研究记录、材料 ID、revision 和 runId 能在真实面板显示。
- [x] 同一来源不会重复创建材料。
- [x] 图片文档中不出现 base64，只保存 `materialId` / `assetId`。
- [x] PPTX 导出只在二进制边界临时解析材料。
- [x] 会话删除后没有孤儿材料、文档、Deck snapshot 或研究记录。

**验收证据：**

- `bun scripts/verify-ui-workbench.mjs --r13`：隔离 Electron 与后端退出码 0，渲染控制台无错误。原生截图入库；演示、画布自动写入研究且 `manualFallback` 为空；任务中心复用同一 `materialId`，文档无内嵌截图；正式工具经 WebSocket 写入，分别推进演示 revision `2→4`、画布 `1→3`。演示浮窗不刷新收到 revision 5，旧版本 PUT 返回 `409 DOCUMENT_CONFLICT`；PNG、PPTX 含图；原始 REST 删除后浮窗收到通知并清理缓存。
- `bun scripts/verify-ui-workbench.mjs`：默认 Electron 工作台回归通过，包括画布撤销、重做与刷新后的 A4 尺寸恢复。
- `bun scripts/verify-model-material-flow.mjs`（模型 `magpie/auto/deepseek-v4.1-flash`，退出码 0，`failures: []`，`consoleErrors: []`、`consoleWarnings: []`，无服务端工具 preload、脚本从不调用业务工具）：
  - 会话预置 LHC 参数文字材料。演示回合模型先 `material_list` + `material_get` 读取该材料，再只对公网实景图缺口调用 `material_research`（`status: researched`、返回 `materialIds` 全部为本次新增图片），经 `deck_create` 和在线 `deck_apply` 把返回的图片 `materialId` 放入第 2 页；Deck 文档 `revision: 5`、图片元素带该 `materialId`、无 `data:image/`、runbook 研究记录包含该 `materialId`。
  - 公网图片实证：`mat_my09fsxxl96i8u`（`CERN LHC Tunnel.JPG`），`source` 为 Commons 文件说明页 `https://commons.wikimedia.org/wiki/File:CERN_LHC_Tunnel.JPG`，`summary` 保留作者 `Nikolai Schwerg`、许可 `CC BY-SA 3.0` 与来源页，材料正文为 261,092 字节 JPEG。模型还在幻灯片/画布中自行标注了许可信息。
  - 画布回合模型先 `material_list` + `canvas_read` 查当前会话材料与 runbook 材料记录，**0 次联网搜索、0 次新图片下载**即直接 `canvas_apply` 的 `add_image(materialId)` 复用同一 `mat_my09fsxxl96i8u`；Canvas 文档 `revision: 4`、元素保留该 `materialId`、无 `data:image/`、runbook 研究记录包含它。两张确认卡（按大纲开始制作、按方案开始制作）均由脚本点击真实 UI 确认卡按钮放行。
- 公网图片链路当前行为：Windows 系统代理经 `researchFetch` 异步读取并缓存，支持 `HTTPS_PROXY` / `MAXMA_RESEARCH_PROXY` 与 `NO_PROXY`；Commons API 返回 `error` JSON（含 `cirrussearch-too-busy-error`）或超时后依次回退到 Commons REST 搜索（`pageids` 保持相关度排序）与百科 `media-list`；下载仅允许 `upload.wikimedia.org` 与 `thumb.wikimedia.org` 并去除 utm 参数；纯补图片用 `needs: []` + `include_images: true` + `imageQuery` 时跳过文字网页检索；含多个 `":["` 的本地化字符串表摘录不写入材料库。
- 适用范围说明：真实模型闭环验收覆盖 `magpie/auto/deepseek-v4.1-flash` 与当前提示词、技能组合，其他模型的工具选择仍可能不同；`sourceRef.trust = "verified"` 表示来源 URL 在本会话工具账本中有记录，不等同于独立事实核验。
- 演示浮窗覆盖实时双窗补丁；画布覆盖真实主窗口的工具回执和刷新，未新增画布独立窗口。

## 预算影响

模型上下文预算：

- `material_research` 保持 deferred。
- 研究工具结果从当前 `12,000` 字符建议收紧到 `8,000` 字符以内。
- 返回摘要、来源和 `materialId`，不把完整网页正文直接回传给模型。
- 图片只返回标题、来源和 ID，不返回 base64。
- 常驻工具预算不变。
- deferred 总预算不得超过 `11,770` 字符。

持久化和网络预算：

- 复用现有单张图片 5MB 限制。
- 单次研究最多 8 个资料需求、3 个查询、3 张图片。
- 研究必须按来源去重。
- 全量网页正文存材料库，模型只读取按需片段。

**预算记录：**

| 指标 | 阶段前 | 阶段后 | 变化原因 | 验证命令 | 证据 |
|---|---:|---:|---|---|---|
| material_research resultBudget | 12000 | 8000 | 返回摘要和 ID | `bun test tests/tool-receipt.test.ts`（在 `bun-sidecar` 执行） | 超长研究结果保留返回的所有 `materialId`，完整回执另存对象图 |
| 单图大小 | 5MB | 5MB | 保持上限，流式检查并提前结束超限下载 | `bun test tests/tool-receipt.test.ts tests/material-tools.test.ts`（在 `bun-sidecar` 执行） | 图文夹具入库通过；无 Content-Length 的超限响应中止、不写材料 |
| deferred 总字符 | 11770 | 11751 | `material_research` 补纯找图参数引导，并精简 `deck_assets` / `material_add` / `material_list` 描述，净还回 19 字符，未改基线 | `node scripts/check-token-budget.mjs` | 常驻工具 10 个 / 4,939 字符，单工具最大 901，系统提示 4,708 字符；文件体量与后端、Sidecar 类型预算通过 |
| 公网图片搜索与下载预算 | 单请求 12s，串行下载最多 45s | 单请求 10s，最多 3 张并行下载（单张仍 15s），单图仍 5MB | 新增 Windows 系统代理与 Commons REST / 百科媒体两级非 Cirrus 回退；下载域名放行 `upload.wikimedia.org` 与 `thumb.wikimedia.org` 并去除 utm 参数 | `bun test tests/research-image-source.test.ts`（在 `bun-sidecar` 执行） | 覆盖 HTTP 200 `cirrussearch-too-busy-error`、Commons REST `pageids` 排序、`thumb.wikimedia.org` 域名、纯图 `needs:[]` 零网页文字搜索与二次 `reused` |

---

# R14：能力发现与 Agent 自主工作协议

## 阶段跟踪

**状态：** `已完成`  
**负责人：** OpenBitFun  
**目标完成日期：** 2026-12-24  
**前置条件：** R12、R13 的对象和运行状态  
**当前阻塞：** 无  
**阶段完成证据：** `bun-sidecar/tests/capability-tools.test.ts`、`bun-backend/tests/capability-docs.test.ts`、`bun scripts/verify-model-capability-flow.mjs`（`auto/deepseek-v4.1-flash`，真实 Electron 工作台两轮模型驱动会话，工具全部由模型自行经 `tool_search` 加载调用，脚本不直接调用业务工具）。

### 工作项

- [x] 建立统一 Capability Descriptor。
- [x] 增加 `capability_list` 和 `capability_get` 的 deferred 查询能力。
- [x] 增加对象搜索和运行状态查询能力。
- [x] 能力注册表成为工具、Pane 和 capabilities 的单一来源。
- [x] 更新 deck、canvas、research skills 的 Agent 工作协议。
- [x] 浏览器、网络、文件和写入能力显示明确可用性和审批要求。
- [x] 验证 Agent 会先读材料和能力，再决定是否联网和制作。

## 目标

让 Agent 不再依赖巨大系统提示词猜测 Maxma 能做什么，而是能主动发现：

- 当前会话有哪些能力。
- 当前有哪些材料和对象。
- 当前有哪些运行任务。
- 哪个文档正在编辑。
- 哪些操作需要用户确认。
- 当前能力是否可用。

这对应 Roam 的：

- `docs` 插件。
- `things` 工具。
- 插件能力声明。
- 工具按需加载。
- 工作区配置继承。

## 能力接口

```ts
export interface CapabilityDescriptor {
  id: string
  version: string
  title: string
  description: string
  scope: 'global' | 'session' | 'object'
  tools: string[]
  objectTypes: string[]
  permissions: Array<
    'read'
    | 'write'
    | 'network'
    | 'browser'
    | 'filesystem'
    | 'execute'
  >
  availability: 'available' | 'disabled' | 'requires_desktop' | 'requires_approval'
  docsRef?: string
}
```

新增查询能力：

```ts
capability_list({
  scope?: 'global' | 'session' | 'object',
  query?: string
})

capability_get({
  capabilityId: string
})

object_search({
  sessionId: string,
  query: string,
  types?: string[]
})

run_status({
  sessionId: string,
  runId?: string
})
```

这些能力应当优先复用已有的 `tool_search` / deferred 工具机制，而不是增加常驻工具。

## Agent 工作协议

为演示、画布和研究任务定义统一决策规则：

```text
1. 读取任务目标和当前产物状态
2. 查询当前会话材料和相关对象
3. 判断资料是否足够
4. 资料不足时执行研究
5. 记录 researchId 和 materialIds
6. 读取能力文档
7. 制定最小工作计划
8. 执行对象修改
9. 读取 revision 和同步回执
10. 执行审阅
11. 只在成功回执后报告完成
```

这一规则不应全部写入系统提示词，而应放在：

- `.maxma/skills/deck/SKILL.md`
- `.maxma/skills/canvas/SKILL.md`
- `.maxma/skills/research-evidence/SKILL.md`
- 新增 `.maxma/skills/maxma-runtime/SKILL.md`

## 主要改动文件

- `bun-sidecar/src/kernel/tools.ts`
- `bun-sidecar/src/tools/descriptor.ts`
- `bun-sidecar/src/kernel/persona-prompt.ts`
- `bun-sidecar/src/kernel/skills.ts`
- `bun-sidecar/src/kernel/capabilities.generated.ts`
- `bun-backend/src/routes/capabilities.ts`
- `bun-backend/src/routes/tools.ts`
- `bun-backend/src/routes/docs.ts`

新增：

- `bun-sidecar/src/kernel/capability-registry.ts`
- `bun-sidecar/src/tools/capability-tools.ts`
- `bun-sidecar/src/tools/object-search.ts`
- `bun-backend/src/routes/capability-docs.ts`

## 迁移策略

### 不新增常驻工具

所有新能力工具必须：

- 默认 deferred。
- 描述长度不超过现有最大单工具长度 `1256`。
- 结果必须经过 `projectToolResult()`。
- 不把整个能力注册表放进系统提示词。
- 不把所有材料标题一次性注入上下文。

### 能力注册表单源

目前工具、Pane、Capabilities 之间有多处手写清单：

- `MAXMA_DEFERRED_TOOLS`
- `WORKBENCH_TABS`
- `PANE_BY_ID`
- `POPOUT_SUPPORTED`
- `capabilities.generated.ts`

R14 应建立注册表生成机制，避免新增能力时漏改某一处。

## 验收标准

- [x] Agent 可以查询当前会话可用工具和面板能力。
- [x] Agent 能查询材料、研究、文档和运行任务。
- [x] 浏览器不可用时，Agent 看到明确的 `requires_desktop`，不会盲目调用。
- [x] 网络研究只在资料不足时发生。
- [x] 演示任务不会默认先使用模板填充。
- [x] 工具失败时，Agent 能区分可重试、需要用户确认、当前能力不可用和输入不合法。
- [x] 系统提示词不因为能力增加而持续膨胀。

## 预算影响

R14 的预算原则是“能力增加，常驻上下文不增加”：

| 指标 | 当前基线 | R14 目标 |
|---|---:|---:|
| 常驻工具数 | 10 | ≤10 |
| 常驻工具总字符 | 4939 | ≤4939 |
| 最大工具描述 | 167 | ≤167 |
| deferred 工具字符 | 11770 | ≤11770 |
| 最大 deferred 工具 | 1256 | ≤1256 |
| 系统提示词 | 4708 | ≤4708 |

**预算记录：**

| 指标 | 阶段前 | 阶段后 | 变化原因 | 验证命令 | 证据 |
|---|---:|---:|---|---|---|
| 常驻工具数 | 10 | 10 | 4 个新查询工具全部 deferred | `node scripts/check-token-budget.mjs` | 10 个，与基线持平 |
| 常驻工具总字符 | 4939 | 4939 | 常驻集合未变 | `node scripts/check-token-budget.mjs` | 4,939 字符（单工具最大 901，最大描述 167） |
| deferred 工具字符 | 11770 | 11226 | 新增 4 个精简 deferred schema，同时精简 office/deck/canvas 冗余参数描述并去重 | `node scripts/check-token-budget.mjs` | 11,226 字符（较基线还回 544；`tool.deferredMaxToolChars` 由 1,256 降至 968） |
| systemPrompt.chars | 4708 | 4700 | 能力详情改为按需 `capability_get` / 技能文档加载，`capabilitiesBlock` 文案精简 | `node scripts/check-token-budget.mjs` | 4,700 字符（还回 8；基线已 `--write` 收紧为 11226 / 968 / 4700） |

**验收执行记录（2026-12-24）：**

| 验证范围 | 命令 / 方式 | 结果 |
|---|---|---|
| 单源生成一致性 | `node scripts/gen-capabilities.ts --check` | `capabilities.generated.ts` 与 `panes.generated.ts` 一致；`CUSTOM_TOOL_SPECS` 42 个自定义工具与真实注册工具 `readOnlyHint`/`deferred` 双向对账通过 |
| Sidecar 全量 | `cd bun-sidecar && bun test` | 674 pass / 0 fail（87 文件，25 快照通过）；类型预算 0 |
| Backend 全量 | `cd bun-backend && bun test` | 首轮 773 pass / 2 fail（新增 `maxma-runtime` 未入两份打包脚本技能清单），补入 `build-desktop-portable.ps1` 与 `build-portable.bat` 后打包清单测试文件 5/5 通过，R14 相关套件复跑 52/52 与 40/40 通过；类型预算 0 |
| Web | `cd web && bun test && bun run typecheck && bun run build` | 686 pass / 0 fail，`tsc --noEmit` 通过，生产构建通过 |
| 体量与空白 | `node scripts/check-file-size-budget.mjs`、`git diff --check` | 通过（源码目录无新增 >800 行文件，无空白错误） |
| 真实模型与 Electron | `bun scripts/verify-model-capability-flow.mjs`（`magpie` / `auto/deepseek-v4.1-flash`，隔离数据目录与端口 8197） | `ok=true`、`failures=[]`，两轮 `done=true`，渲染 consoleErrors=0。Turn 1 模型自行经 `tool_search` 后依次调用 `capability_list`、`material_list`、`capability_get`、`object_search`、`run_status`，随后 `deck_create` + 3 次 `deck_apply` 生成 2 页草稿《远程团队异步协作的两个核心原则》，材料查询先于制作，资料足够未强行联网；最终统一文档 `revision=5` 与最后一次 `deck_apply` 返回的 `revision=5` 完全一致（修复了 `putDocument` 不传显式 `revision` 导致的行 revision 与演示 revision 两套计数分叉），`deckPaneVisible=true`。Turn 2 对失效 id `mat_r14_missing_0001` 仅调用 1 次 `material_get`，收到 `ok:false / failureKind:invalid_input / retryable:false / hint`（抛出异常经 `adaptDescriptorToPi` 统一归一化），随后调 `run_status` 查到 `state=failed`，隔离 SQLite `agent_runs` 对应行 `state=failed` 且 `receipt.failureKind=invalid_input` |
| REST 与文档接口 | 脚本内 `GET /api/capabilities/registry`、`GET /api/capability-docs/deck`、`GET /api/docs` | registry 返回统一 `CapabilityDescriptor`（无桌面桥时 `browser` 能力为 `requires_desktop`）；能力文档返回含 `maxma-runtime` 与 `failureKind` 的真实 SKILL.md；`GET /api/docs` 返回不含 `payload` 的摘要列表 |

---

# R15：工作台宿主、运行态和性能治理

## 阶段跟踪

**状态：** `已完成`  
**负责人：** OpenBitFun  
**目标完成日期：** 2026-12-24  
**前置条件：** R11、R12  
**当前阻塞：** 无  
**阶段完成证据：** `bun scripts/verify-workbench-r15.mjs`（`auto/deepseek-v4.1-flash` 真实模型生成运行记录，真实 Electron 桌面 preload 工作台实测全部通过，`ok=true`、`failures=[]`）、`bun scripts/verify-ui-workbench.mjs`（P1 工作台全量回归通过，`consoleErrors=[]`）、Web `bun test`（705 pass / 0 fail）与 `bun run typecheck`。

### 工作项

- [x] 建立统一 Runtime 状态条。
- [x] 建立运行任务状态 store。
- [x] 将同步状态、研究进度和诊断摘要接入现有任务/活动区域。
- [x] 不新增不必要的工作台 Pane。
- [x] 统一 Pane Registry，消除多处 tab 和 popout 硬编码。
- [x] 降低事件流引起的整棵工作台重渲染。
- [x] 验证 Pane 切换、断线恢复、远程 patch 和文档同步性能。

## 目标

借鉴 Roam 的 App / Pane / Settings 结构，进一步降低 Maxma 工作台的拥挤和割裂感。

R15 不新增大量面板，而是让现有面板共享：

- Runtime 状态。
- Agent Run。
- 对象选择。
- 同步回执。
- 错误和重试。
- 当前会话上下文。

## 工作台结构

```text
工作台
├── 任务 / 活动
├── 材料
├── 演示
├── 画布
├── 浏览器
├── 文件
├── 变更
└── 诊断抽屉
```

不把“能力列表”“运行日志”“同步状态”“研究记录”全部变成新 Pane。

推荐做法：

- 任务和研究进度进入任务/活动面板。
- 材料来源和引用进入材料面板。
- Deck/Canvas 内显示最小化研究状态。
- Runtime 状态进入工作台顶部状态条。
- 详细诊断放入抽屉或命令面板。
- 只有真正需要持续阅读的内容才成为独立面板。

## 主要改动文件

- `web/src/components/workbench/WorkbenchHost.tsx`
- `web/src/components/workbench/panes.ts`
- `web/src/components/workbench/paneProps.ts`
- `web/src/components/workbench/WorkbenchPaneShell.tsx`
- `web/src/stores/workbench.ts`
- `web/src/lib/windowLayout.ts`
- `web/src/hooks/chat/sessionConnection.ts`
- `web/src/stores/taskRunbooks.ts`
- `web/src/components/workbench/TasksPane.tsx`
- `web/src/components/workbench/MaterialsPane.tsx`
- `web/src/components/workbench/deck/DeckPane.tsx`
- `web/src/components/workbench/design/DesignCanvasPane.tsx`

新增：

- `web/src/components/workbench/RuntimeStatusStrip.tsx`
- `web/src/components/workbench/RuntimeDiagnosticsDrawer.tsx`
- `web/src/components/workbench/useRuntimeSnapshot.ts`
- `web/src/lib/workbenchEventBuffer.ts`
- `web/src/stores/runtimeRuns.ts`

## 性能改造

### 事件流

- `sessionConnection.ts` 只负责接收和路由。
- `RuntimeEventEnvelope` 进入统一事件缓冲层。
- 同类高频事件合并。
- token、鼠标、画布光标等事件不触发完整工作台重渲染。
- Deck/Canvas patch 按 revision 合并。
- 结构化状态更新使用 selector，避免整个 WorkbenchHost 重渲染。

### 状态持久化

当前 `workbench.ts` 已有 v2 UI 状态和 v1 兼容读取，后续必须继续保留兼容：

- 旧 key 继续读取。
- 新字段增加 schema version。
- sessionTabs 改为可选持久化。
- 不把对话内容、工具结果和大对象写入工作台 UI 状态。
- 保留 `storage` 事件跨窗口对账和墓碑机制。

### Pane 注册

收敛这些多处硬编码：

- `WorkbenchTab`
- `WORKBENCH_TABS`
- `WORKBENCH_PANES`
- `POPOUT_SUPPORTED`
- `availableWorkbenchTabs`

统一由 Pane Registry 派生。

## 运行诊断接口

```ts
export interface RuntimeDiagnostics {
  sessionId: string
  runtime: SessionRuntimeSnapshot
  runs: AgentRun[]
  recentEvents: Array<{
    type: string
    at: number
    ok: boolean
  }>
  sync: {
    deck?: SyncStatus
    canvas?: SyncStatus
    materials?: SyncStatus
  }
  metrics?: {
    lastTurnMs?: number
    lastToolMs?: number
    toolResultChars?: number
    contextUsage?: number
  }
}
```

## 验收标准

- [x] 工作台首次打开不加载未访问 Pane。
- [x] Pane 切换不导致会话重连。
- [x] 同一会话最多保持一个主 WebSocket。
- [x] 运行任务切换 Pane 后仍显示正确状态。
- [x] Deck/Canvas 远程 patch 不会导致重复回执。
- [x] 研究、材料、revision 和 runId 在真实面板显示一致。
- [x] 断网恢复后，待同步对象可恢复。
- [x] 工作台宽度、Pane 顺序、sessionTabs 升级后不丢失。
- [x] 诊断信息不挤占主要创作空间。

性能目标：

- [x] 本地 Pane 切换 P95 ≤ 150ms。
- [x] 已加载 Pane 的再次切换不重新初始化。
- [x] Runtime 状态刷新不触发整个聊天区重绘。
- [x] 运行中高频事件不造成明显输入延迟。
- [x] 文档 patch 应用到面板的 P95 ≤ 300ms。
- [x] WebSocket 重连后状态恢复时间 P95 ≤ 2s。

## 预算影响

- 不增加模型工具。
- Runtime 诊断不进入 prompt。
- 运行指标只写日志和 UI store。
- 工作台状态不保存工具全文。
- UI 性能优化应降低重复请求和重复渲染，预期减少无效网络和模型调用，但不直接改变 token baseline。

**预算记录：**

| 指标 | 阶段前 | 阶段后 | 变化原因 | 验证命令 | 证据 |
|---|---:|---:|---|---|---|
| 常驻工具数 | 10 | 10 | 不增加工具 | `node scripts/check-token-budget.mjs` | 10 个 / 4,939 字符，持平基线 |
| systemPrompt.chars | 4700（R14 收紧后基线，原方案表为 4708） | 4700 | 诊断与运行指标不进 prompt | `node scripts/check-token-budget.mjs` | 4,700 字符，与基线持平 |
| deferred 工具字符 | 11226 | 11226 | 不改动工具 schema | `node scripts/check-token-budget.mjs` | 11,226 字符，持平基线 |
| Pane 切换 P95 | 阶段前未单独采样 | 11.5ms | memo PaneSlot、context 隔离非目标 Pane props、宿主窄 selector | `bun scripts/verify-workbench-r15.mjs` | 24 次真实按钮点击切换 P95 11.5ms（≤150ms），DOM 引用未重建 |
| 文档 patch P95 | 阶段前未单独采样 | 30ms | 事件缓冲按 revision 合并并保留最早 base_updated_at 桥 | `bun scripts/verify-workbench-r15.mjs` | 单条远端 patch 8 次采样 P95 30ms（≤300ms）；3-patch burst 合并应用 60.2ms |

**验收执行记录（2026-12-24）：**

| 验证范围 | 命令 / 方式 | 结果 |
|---|---|---|
| Web 单测与类型/构建 | `cd web && bun test && bun run typecheck && bun run build` | 705 pass / 0 fail（新增 `workbenchEventBuffer`、`runtimeRuns`、`panePropsR15`、`canvasSyncR15` 测试并扩充 `workbenchUiState`、`sessionRuntime`）；`tsc` 通过；生产构建通过 |
| 预算与体量 | `node scripts/check-token-budget.mjs`、`check-type-budget.mjs`、`check-file-size-budget.mjs`、`git diff --check` | token 13 项全部持平基线；类型错误 Sidecar/Backend 均 0；体量棘轮通过（`DeckPane.tsx` 保持 799 行，`WorkbenchHost.tsx` 699 行） |
| R15 真机端到端与性能 | `bun scripts/verify-workbench-r15.mjs`（真实 Electron + 桌面 preload + `auto/deepseek-v4.1-flash`） | `ok=true`、`failures=[]`、`consoleErrors=[]`。首屏仅挂载 1 个 `reasoning` Pane；主 WS 全程 1 条（切 Pane 与 3 次主动断开重连后均保持 1 条，切 Pane 发送 WS 帧 0）；任务面板 run 状态与 `GET /api/runs` 一致；材料面板显示来源 `example.com` 与研究引用数 `引用 1`；演示面板 `data-deck-revision` 与统一文档一致；切换后 DOM 引用不变；WS 重连后 Runtime 恢复 P95 21.2ms（close→恢复总耗时 0.93–1.22s 含退避）；模型回合期间 >50ms 长任务数为 0；`version: 3` 持久化的 `sessionTabs`、宽度 404、顺序在真实 reload 后完整恢复；诊断抽屉为 aside 内覆盖层，工作台宽 380 / 聊天宽 688 前后不变 |
| P1 工作台既有真机回归 | `bun scripts/verify-ui-workbench.mjs` | 通过（文件/编辑器/命令/变更/任务/演示/画布/弹窗/浏览器/窄窗/浅色模式全部通过，`consoleErrors=[]`） |
| 断网待同步与重连恢复 | `web/tests/canvasSyncR15.test.ts` 与 WS 断开重连实测 | 离线失败草稿记入 `pendingOfflineWrites`、状态标 `offline`；恢复后 `retryPendingCanvasWrites` 重发成功归 `idle`；WS `onopen` 重连钩子自动调用重试并触发运行记录刷新 |

---

# R16：插件化边界、Supervisor 和远程就绪

## 阶段跟踪

**状态：** `已完成`  
**负责人：** OpenBitFun  
**目标完成日期：** 2026-12-24  
**前置条件：** R11–R15 核心协议  
**当前阻塞：** 无  
**阶段完成证据：** Sidecar 686、后端 785、Web 712 单测全过，Web 生产构建通过；token/file/type/gen-capabilities 预算门禁与 `git diff --check` 全过；`bun scripts/verify-workbench-r16.mjs` 真实 Electron 25 项检查全过（`consoleErrors=[]`）；`bun scripts/verify-ui-workbench.mjs` P1 回归通过

### 工作项

- [x] 建立 `MaxmaPluginManifest` 和 `MaxmaPlugin` 契约。
- [x] 让 deck、canvas、materials、research、browser、memory、cowork、docs、tasks 通过 Registry 注册。
- [x] 建立插件健康状态和依赖检查。
- [x] 统一管理 Backend、Sidecar、Browser Bridge 和 Worker 的进程健康。
- [x] 实现失败重启、指数退避和重启上限。
- [x] 建立本地 IPC、loopback HTTP、WebSocket、remote 的传输抽象。
- [x] 先支持内置和受信任目录插件，不直接开放任意远程代码热加载。

## 目标

借鉴 Roam 的插件系统，为 Maxma 建立稳定的能力扩展边界。

R16 不要求马上支持任意第三方插件和远程 Agent，而是先把内置能力变成可注册模块：

- deck
- canvas
- materials
- research
- browser
- memory
- cowork
- docs
- tasks

## 插件接口

```ts
export interface MaxmaPluginManifest {
  id: string
  version: string
  apiVersion: number
  title: string
  description: string
  scopes: Array<'backend' | 'sidecar' | 'web' | 'desktop'>
  capabilities: string[]
  objectTypes?: string[]
  tools?: string[]
  panes?: string[]
  dependencies?: string[]
  permissions?: string[]
}
```

```ts
export interface MaxmaPlugin {
  manifest: MaxmaPluginManifest

  registerCapabilities?(registry: CapabilityRegistry): void
  registerTools?(registry: ToolRegistry): void
  registerObjects?(registry: ObjectRegistry): void
  registerRoutes?(registry: RouteRegistry): void
  registerPanes?(registry: PaneRegistry): void
  registerDocs?(registry: DocsRegistry): void
}
```

## 主要改动文件

### Sidecar

- `bun-sidecar/src/kernel/extensions.ts`
- `bun-sidecar/src/kernel/plugin-models.ts`
- `bun-sidecar/src/kernel/tools.ts`
- `bun-sidecar/src/kernel/capabilities.generated.ts`
- `bun-sidecar/src/kernel/bridge/create-session.ts`

新增：

- `bun-sidecar/src/plugins/plugin-contract.ts`
- `bun-sidecar/src/plugins/plugin-registry.ts`
- `bun-sidecar/src/plugins/plugin-loader.ts`
- `bun-sidecar/src/plugins/plugin-health.ts`

### Backend

- `bun-backend/src/routes/plugins.ts`
- `bun-backend/src/routes/extensions.ts`
- `bun-backend/src/routes/capabilities.ts`
- `bun-backend/src/app-routes.ts`

新增：

- `bun-backend/src/services/plugin-registry.ts`
- `bun-backend/src/services/plugin-health.ts`

### Web / Desktop

- `web/src/api/plugins.ts`
- `web/src/components/workbench/panes.ts`
- `desktop/electron/main.cjs`
- `desktop/electron/preload.cjs`
- `desktop/electron/browser-view.cjs`

新增：

- `web/src/lib/pluginRegistry.ts`
- `web/src/types/plugins.ts`
- `desktop/electron/runtime-supervisor.cjs`

## 插件加载策略

### 第一阶段：内置插件注册

deck、canvas、materials 等仍然打包在 Maxma 中，但通过统一注册表注册。

### 第二阶段：启动时插件

只允许从受信任目录加载：

```text
Maxma/plugins/<plugin-id>/
  plugin.json
  backend/
  sidecar/
  web/
  docs/
```

### 第三阶段：动态安装

后续再支持：

- 本地目录
- Git 仓库
- npm 包
- 签名和版本校验
- 依赖检查
- 禁用和回滚

不建议在 R16 一开始就允许任意远程代码热加载。

## Supervisor

借鉴 Roam 的 Supervisor，Maxma 桌面端应统一管理：

- Backend
- Sidecar
- Browser Bridge
- Session Worker
- 插件加载状态

状态接口：

```ts
export interface ProcessHealth {
  name: 'backend' | 'sidecar' | 'browser' | 'worker'
  pid?: number
  status: 'starting' | 'ready' | 'stopped' | 'failed' | 'restarting'
  startedAt?: number
  restartCount: number
  lastExitCode?: number
  lastError?: string
}
```

基本策略：

- 进程异常退出后指数退避重启。
- 连续失败达到上限后停止重试并提示用户。
- 工作台显示明确的 Runtime 诊断。
- 用户可以执行 restart，而不用手动关闭整个桌面端。
- 日志与用户内容分离。

## 远程就绪

R16 只做传输抽象，不直接扩大到公网：

```ts
export interface RuntimeTransport {
  kind: 'local-ipc' | 'loopback-http' | 'websocket' | 'remote'
  connect(): Promise<void>
  send(method: string, payload: unknown): Promise<unknown>
  close(): Promise<void>
}
```

所有面板和 Agent 只依赖 `RuntimeTransport`，不直接假设一定是本地进程。

这样未来可以支持：

- 远程 Worker
- SSH 会话
- 第二台 Maxma 机器
- 浏览器端连接
- 云端研究 Worker

但 R16 阶段仍默认只启用本地传输。

## 验收标准

- [x] deck、canvas、materials、research 可以通过 Plugin Registry 注册。
- [x] 插件版本不兼容时拒绝加载并给出明确错误。
- [x] 插件加载失败不会拖垮核心 Runtime。
- [x] 未声明的工具、Pane、对象类型不会被 Agent 或前端使用。
- [x] 插件可以暴露文档和能力描述。
- [x] 禁用插件后，已有会话可以恢复，相关对象显示为不可用而不是损坏。
- [x] Backend、Sidecar、Browser Bridge 发生异常时可以自动恢复或明确报告。
- [x] 本地传输和未来远程传输使用同一上层接口。
- [x] 核心包仍能在不加载第三方插件时正常运行。

## 预算影响

- 插件清单不进入系统提示词。
- 插件工具默认 deferred。
- 插件只有在会话声明需要时才装配。
- 第三方插件结果统一经过 `projectToolResult()`。
- 单个插件不能突破全局工具回执、图片和上下文上限。
- 模型预算基线继续保持不变。

**预算记录：**

| 指标 | 阶段前 | 阶段后 | 变化原因 | 验证命令 | 证据 |
|---|---:|---:|---|---|---|
| tool.count | 10 | 10 | 默认全部内置插件启用，插件清单与外部插件工具不进入常驻声明 | `node scripts/check-token-budget.mjs` | 10 个，与基线持平 |
| tool.totalChars | 4939 | 4939 | 内置工具描述与 schema 未改动 | 同上 | 4,939 字符，与基线持平 |
| deferredMaxToolChars | 968（基线实测；原表 1256 为早期估算） | 968 | 外部插件工具强制 deferred，不进入默认探针目录 | 同上 | 968，与 `tool.deferredMaxToolChars` 基线持平 |
| tool.deferredChars | 11226 | 11226 | 默认工具 schema 集合未变化；外部插件工具仅由受信任目录显式加载 | 同上 | 11,226 字符，与基线持平 |
| systemPrompt.chars | 4700 | 4700 | 插件清单不进系统提示词 | 同上 | 4,700 字符，与基线持平 |

**验收执行记录（2026-12-24）：**

| 验收面 | 命令 / 场景 | 结果与证据 |
|---|---|---|
| Sidecar 单测与边界 | `cd bun-sidecar && bun test`；新增 `tests/plugin-registry.test.ts` | 686 pass / 0 fail。覆盖 9 内置经统一 Registry 注册、apiVersion=99 拒绝并返回期望/实际版本、5 类未声明贡献拒绝与暂存事务不残留、依赖缺失/循环/乱序拓扑、受信任目录符号链接逃逸与 `../` 逃逸拒绝、http(s) 入口拒绝、外部工具强制 deferred 与结果预算封顶（自报 999,999 封顶到全局 16,000 内）、旧会话已装配工具被 `PLUGIN_DISABLED` 拦截且重新启用恢复、`MAXMA_PLUGIN_REGISTRY=off` 完全回退旧行为。同步修正历史遗留断言 `capabilities.test.ts` 的 `POPOUT_PANES` 为现行单源 `POPOUT_PANE_SET` |
| 后端与 Supervisor | `cd bun-backend && bun test`；新增 `tests/plugin-registry-r16.test.ts`、`tests/runtime-supervisor.test.ts` | 785 pass / 0 fail。覆盖启停 REST、DSH `/api/plugins` 原契约共存、禁用 deck 文档标不可用且数据完整/PUT 403/对象标不可用/重启用恢复、后端内存会话表为空但磁盘文档在时仍可访问且删除后 404、依赖冲突 409、非本机 403、插件能力与技能文档可读；Supervisor 模拟时钟下指数退避序列、稳定清零、超上限停重与告警、真实子进程崩溃换新 pid、Browser Bridge 独立重启、IPC 来源与名称白名单校验 |
| Web 单测与构建 | `cd web && bun test`、`bun run build` | 712 pass / 0 fail；tsc 与 vite 构建通过。覆盖四类 `RuntimeTransport` 同一 `fetchProcessHealth`/`restartRuntimeProcess` 接口契约、WS 超时与 close 挂起拒绝、remote 显式 baseUrl、插件 store 引用稳定与错误回执、禁用面板过滤与回退 |
| 统一预算与静态门禁 | `node scripts/check-token-budget.mjs`、`check-file-size-budget.mjs`、`check-type-budget.mjs`、`node scripts/gen-capabilities.ts --check`、`git diff --check` | 全部通过；token 13 项与基线完全持平（常驻 10 / 4,939，deferred 11,226，最大 deferred 968，最大单工具 901，最大描述 167，系统提示 4,700）；体量棘轮通过；Sidecar/Backend 类型错误均为 0 |
| 真实 Electron 端到端 | `bun scripts/verify-workbench-r16.mjs`（生产 `preload.cjs` + 生产 `runtime-supervisor.cjs` + 真实后端子进程 + 真实 `browser-agent-server.cjs` 回环桥） | 25 项检查全过，`consoleErrors=[]`、`transientErrors=0`。sessionId `1a54cda4cdb64f1c938ea8e21fb1c987`；materialId `mat_my0ehj4mvn5r2c`；deck objectId `deck:1a54cda4cdb64f1c938ea8e21fb1c987`（初始 revision 0 → 恢复写入 revision 1）；canvas objectId `canvas:1a54cda4cdb64f1c938ea8e21fb1c987`；runId `run-r16-deck-init`、`run-r16-canvas-init`、恢复写入 `run-r16-deck-recover`。真机验证：内置与外部 deferred 插件经 REST/UI 可见可启停；apiVersion=99 与入口抛错插件隔离显示且核心正常；UI 停用 deck 后 chip 消失、面板选择器不再提供、activeTab 回退、文档只读保留、旧会话工具出口拦截、重启用恢复；materials 依赖冲突在抽屉显示原因；抽屉进程健康走 `local-ipc`；Browser Bridge 重启后端 pid 不变；后端手动重启与 SIGKILL 崩溃均自动换新 pid 恢复 ready、窗口未重载、WS 自动重连且 Runtime 标签恢复一致；本地 IPC 与回环 HTTP 读到同一进程健康视图；侧边栏宽度未增加 |
| 既有工作台回归 | `bun scripts/verify-ui-workbench.mjs` | P1 全部通过（文件/编辑器/命令/变更/任务/演示/画布/弹窗/浏览器/窄窗/浅色），`consoleErrors=[]` |

真机拓扑说明：桌面端 Sidecar 内核与 Session Worker 实际运行在后端进程内，Browser Bridge 运行在 Electron 主进程内；Supervisor 对 backend/browser 直接管理独立控制器，对 sidecar/worker 通过 followers 映射 backend 状态与重启（restart(sidecar/worker) 重启后端内核与运行时而不关闭桌面壳），并提供 Browser Bridge 独立启停。能力插件与既有 DSH 模型插件（`/api/plugins`）分开存储和路由；外部插件声明的 `routes` 在 R16 仅登记元数据，不自动挂载到 Hono 路由表；不开放远程代码热加载。

---

# 统一迁移策略跟踪

## 影子到统一读取

- [x] 所有新能力先支持 `shadow`。
- [x] 旧读路径在双写阶段继续可用。
- [x] 新读路径出现错误时回退旧路径。
- [x] 统一读取经过真实面板和双窗口验证。
- [x] 旧写路径在兼容期内不删除。
- [x] 删除旧写路径前记录迁移完成证据。

> 证据：`bun-backend/tests/migration-switches-r11.test.ts`、`bun-sidecar/tests/migration-switches-sidecar.test.ts`（三态开关、坏表回退旧数据源、shadow 对比统计 `getObjectGraphShadowStats`）；兼容期内未删除任何旧写路径（`saveDeckSnapshot`/`loadSessionDeck` 在 legacy/dual 下继续读写），因此「删除旧写路径前记录迁移完成证据」按前置条件登记：迁移完成证据已在本节与变更记录中落账，旧写路径按兼容要求保留。真实双窗口统一读取与远端 patch 同步在开发态（R12 既有验收）与本次真实安装包 popout 双窗口验收中均通过。

建议配置开关：

```text
MAXMA_RUNTIME_V2=shadow|on|off
MAXMA_OBJECT_GRAPH=shadow|on|off
MAXMA_DOC_SOURCE=legacy|dual|unified
MAXMA_CAPABILITY_REGISTRY=off|shadow|on
MAXMA_PLUGIN_REGISTRY=off|on
MAXMA_RUNTIME_DIAGNOSTICS=off|on
```

## 数据迁移

- [x] 只新增表和索引。
- [x] 保留现有数据库。
- [x] 旧数据按需回填。
- [x] `agent-store.db` 新字段有显式 `ALTER TABLE`。
- [x] 会话删除清理具备可重入性。
- [x] 清理失败进入审计和诊断。
- [x] Windows SQLite 句柄约束得到回归验证。

> 证据：`bun-sidecar/tests/migration-switches-sidecar.test.ts` 用真实旧版 `agent-store.db` 文件原地升级验证（无 `source_key` 的 `materials` 回填、缺列的 `objects`/`object_links`/`agent_runs` 显式 `ALTER TABLE` 保数据、无 `session_id` 列的 `object_event_dedup` 重建保留旧行、库文件不删、其他会话行不变），以及 legacy deck 按需回填 `docs` 与 `MAXMA_DOC_SOURCE` 三态；`bun-backend/tests/session-cleanup-diagnostics.test.ts` 验证可重入清理、故障注入步骤隔离、错误写入 `audit_log.jsonl`（`status:"error"`）与 `ErrorCollector`、重启后非 live 无 JSONL 但有产物的会话可删除；`bun-backend/tests/migration-switches-r11.test.ts` 覆盖 `object_event_dedup` 的 Windows SQLite 句柄 `prepare().finalize()` 约束与失败不占去重记录。

## 前端缓存

- [x] Deck IndexedDB 继续可作为离线缓存。
- [x] Canvas IndexedDB 继续可作为本地编辑缓存。
- [x] `/api/docs` 逐步成为远端事实源。
- [x] 旧缓存可以在升级后读取。
- [x] 缓存对象带 schema version 和 revision。

> 证据：`web/tests/indexedDbCacheMigration.test.ts`（5 项单测，Deck/Canvas `DB_VERSION=2` 升级只补缺失 store 不清表、写入带 `schemaVersion`/`revision`、旧记录读取补默认值且缓存元数据不污染项目相等比较）；真实 Chromium IndexedDB 升级在打包实测 `real_chromium_indexeddb_v1_to_v2_upgrade_preserves_records` 中通过；`/api/docs` 读写与 `deckSync`/`designCanvasStorage` 同步链路保持远端事实源优先。

## 统一回执

所有跨面板操作必须带回执：

```ts
interface SyncReceipt {
  ok: boolean
  sessionId: string
  runId?: string
  objectId: string
  objectType: string
  revision: number
  changed: boolean
  materialIds: string[]
  sourceRefs: SourceRef[]
  conflict?: {
    currentRevision: number
    reason: 'stale_revision' | 'conflict'
  }
}
```

- [x] 文档写入返回 `SyncReceipt` 等价信息。
- [x] Deck 远程 patch 返回对象、revision 和 runId。
- [x] Canvas 远程 patch 返回对象、revision 和 runId。
- [x] 材料研究返回 researchId、materialIds 和来源。
- [x] 冲突回执包含当前 revision。
- [x] 重复回执不会造成重复写入。

> 证据：`bun-backend/src/routes/docs.ts` PUT 200 回执含 `ok/sessionId/objectId/objectType/revision/changed/runId/materialIds/sourceRefs/object`，409 回执含顶层 `ok:false`、`receipt.conflict:{currentRevision,reason}` 与 `error.currentRevision/reason`；WS `client-messages.ts` patch 广播与 `deck_project_patch`/`canvas_project_patch` 冲突帧均带 `runId`/`objectId`/`revision`（字面量事件名满足引擎边界纪律扫描），重复内容幂等返回不推进 revision 不重复广播，`claimEvent` 移至保存成功后执行（保存/冲突失败不占去重记录）；`bun-sidecar/tests/tool-receipt.test.ts` 与 `research-cancel-receipt.test.ts` 验证 `material_research`/`researchReceipt` 顶层 `sourceRefs` 及 graph off 兼容。

# R11–R16 总验收矩阵

| 能力 | R11 | R12 | R13 | R14 | R15 | R16 |
|---|---:|---:|---:|---:|---:|---:|
| 会话 Worker 状态 | ✓ |  |  |  | ✓ | ✓ |
| 统一事件信封 | ✓ | ✓ |  | ✓ | ✓ | ✓ |
| Agent Run |  | ✓ | ✓ | ✓ | ✓ | ✓ |
| 对象引用 |  | ✓ | ✓ | ✓ | ✓ | ✓ |
| 材料优先研究 |  |  | ✓ | ✓ | ✓ |  |
| Deck/Canvas 统一文档事实源 |  |  | ✓ |  | ✓ |  |
| 能力发现 |  |  |  | ✓ |  | ✓ |
| 工作台可观测性 |  |  |  |  | ✓ | ✓ |
| 插件注册表 |  |  |  |  |  | ✓ |
| 远程传输抽象 |  |  |  |  |  | ✓ |

# 统一验收命令

以下命令用于阶段完成前的基础闸门；按仓库实际脚本和工作目录执行：

```text
node scripts/check-token-budget.mjs
node scripts/check-file-size-budget.mjs
node scripts/check-type-budget.mjs
bash scripts/verify-all-gates.sh
```

阶段专项测试按阶段登记在上方“验收证据”列中。真实面板验收必须记录：

- sessionId
- objectId / documentId
- runId
- revision
- materialIds
- 事件或回执类型
- 发生冲突时的 currentRevision
- 双窗口或真实 Electron 验证结果

# 收尾核查与打包实测证据（2026-12-24）

## 迁移开关最终行为（代码实测）

| 开关 | 取值与默认 | 实测行为 | 测试证据 |
|---|---|---|---|
| `MAXMA_RUNTIME_V2` | `off` / `shadow` / `on`，默认 `on` | `off` 跳过 Runtime 投影；`shadow` 记录投影但路由响应不附带运行时模式字段；`on` 正常返回投影 | `bun-backend/tests/migration-switches-r11.test.ts` |
| `MAXMA_OBJECT_GRAPH` | `off` / `shadow` / `on`，未设默认 `shadow` | `off` 仅走旧表读取且回执不附对象图字段；`shadow` 读对象图并对照旧源累计 `getObjectGraphShadowStats`；`on` 优先对象图；对象图查询抛错自动回退 `materials`/`decks`/`docs` 旧源且不复活 tombstone | `migration-switches-sidecar.test.ts`、`tool-receipt.test.ts` |
| `MAXMA_DOC_SOURCE` | `legacy` / `dual` / `unified`，默认 `dual` | `legacy` 走 `decks` 快照；`dual` 写 `docs`、缺行时从旧 `decks` 按需回填；`unified` 只读写 `docs` 不回填；`MAXMA_DOC_STORE=off` 关闭统一文档存储 | `migration-switches-sidecar.test.ts` |
| `MAXMA_CAPABILITY_REGISTRY` | `off` / `shadow` / `on`，默认 `on` | `off` `/api/capabilities/registry` 返回旧 Pane 列表与 `registryMode:"off"`，`capability_list`/`capability_get` 返回旧工具目录；`shadow` 主结果与 `on` 一致并附 `shadow` 对比字段；`on` 返回统一能力目录 | `migration-switches-r11.test.ts`、`migration-switches-sidecar.test.ts`、`capability-tools.test.ts` |
| `MAXMA_PLUGIN_REGISTRY` | `off` / `on`（建议写法，代码布尔开关），默认 `on` | `off` 全部内置能力回退旧行为不做插件裁剪；`on` 启用 9 内置与受信任目录插件注册、启停联动裁剪 | `plugin-registry.test.ts`、`plugin-registry-r16.test.ts`、安装包实测 |
| `MAXMA_RUNTIME_DIAGNOSTICS` | `off` / `on`（建议写法，代码布尔开关），默认 `on` | `off` 仅关闭诊断读取（`/api/diagnostics/error-log*`、`/logs` 返回 503 `RUNTIME_DIAGNOSTICS_DISABLED`），不阻断运行；`on` 正常读取 | `migration-switches-r11.test.ts` |

## 全量闸门、回归与预算（2026-12-24 实测）

- 统一验收命令实跑：`node scripts/check-token-budget.mjs`、`node scripts/check-file-size-budget.mjs`、`node scripts/check-type-budget.mjs` 全部 PASS；`bash scripts/verify-all-gates.sh` 输出「全部闸门通过」（exit 0）。
- `verify-all-gates.sh` 关键数字：Sidecar `706 pass / 0 fail`、CORE 名单 56 项行覆盖率全部 ≥65%（补登 `capability-registry` 实测行覆盖 95.56%，DEBT 8 项不低于下限）、Sidecar `tsc` 0 错；Backend `794 pass / 0 fail`；Desktop `21 pass / 0 fail`；Web `tsc` 0 错、`717 pass / 0 fail`、ESLint 改动文件 0 error；Web 生产构建通过；颜色/间距/排版/动效/玻璃层/对比度/无紫/饱和度/主色填充/能力清单一致性 9 项 UI 与契约守卫全部 PASS。
- 既有真机回归：`bun scripts/verify-workbench-r16.mjs` 25/25 项通过（sessionId `92c93813d895495784103e4273cd4d9b`，失败列表为空）；`bun scripts/verify-ui-workbench.mjs` P1 界面验证通过（`consoleErrors: []`）。

### 预算与棘轮（基线值对比）

| 项目 | 基线值 | 本次实测值 | 变化 |
|---|---:|---:|---|
| 默认工具数 / 总描述字符 | 10 / 4,939 | 10 / 4,939 | 持平 |
| deferred 工具总字符 / 单 deferred 最大字符 | 11,226 / 968 | 11,226 / 968 | 持平 |
| 单工具最大字符 / 最大描述字符 | 901 / 167 | 901 / 167 | 持平 |
| 系统提示词字符 | 4,700 | 4,700 | 持平 |
| 类型债（Sidecar / Backend） | 0 / 0 | 0 / 0 | 持平 |
| 文件体量棘轮（>800 行基线） | 1 个未超基线 | 1 个未超基线 | 持平 |

## 真实安装包（Portable ZIP 解压直跑）实测

- 构建命令：`powershell -ExecutionPolicy Bypass -File ./build-desktop-portable.ps1 -SkipDependencyInstall`（官方构建链：前端 Vite 构建、后端 `build-server.mjs` bundle 与 139 个外部依赖暂存、插件栈与内置技能暂存、electron-builder `win-unpacked` 并压缩 ZIP）。
- 产物：`dist/electron-portable/MaxmaHere-2.8.16-portable-x64.zip`，大小 312,906,458 字节（298.4 MiB）；SHA-256 `3b527e3d6b23e445fc83e6e53e59bbc192904a4af5af672f60e3504e4514b5c7`（与随包 `.sha256` 文件一致，另验二进制模式 `*` 文件名格式）。
- 验收方式：将 ZIP 用 `System.IO.Compression.ZipFile.ExtractToDirectory` 解压到全新独立目录（非直接运行仓库 `win-unpacked`），直接启动解压目录内的 `MaxmaHere.exe`（`app.isPackaged=true`），通过 `window.maxmaDesktop.supervisor` 生产 preload IPC 与最小 CDP（仅 `Runtime.evaluate`，未启用 Network 域）驱动真实面板，SQLite 校验用包内 `resources/maxma/bun.exe` 只读查询真实 `agent-store.db`。
- 验收脚本：`bun scripts/verify-packaged-desktop-r16.mjs <解压目录>`，16 项检查全部通过（`ok:true`、`failures:[]`）。

| 检查项 | 结果与关键回执/数据 |
|---|---|
| asar 与后端 bundle 接线 | 通过：`app.asar` 含 `electron/runtime-supervisor.cjs` 且 `main.cjs`/`preload.cjs` 含 Supervisor 接线；包内 `server.js` 含插件注册表路由与 `PLUGIN_API_INCOMPATIBLE` |
| 插件注册与隔离 | 通过：9 个内置插件默认启用；外部受信任 `pkg_ext` 默认启用且启停实时增减 `pkg_echo_tool`（`/api/tools`）；`pkg_badver`（apiVersion=88）拒绝并显示 `PLUGIN_API_INCOMPATIBLE`；停用依赖中的 `materials` 被拦截并在 UI `[data-plugin-error]` 显示冲突原因 |
| deck 插件启停与文档保护 | 通过：停用 deck 后 Pane chip 从 UI 移除，`GET /api/docs/deck` 返回 `pluginDisabled:true` 且原文档可读，PUT 返回 403 `PLUGIN_DISABLED`；重新启用后 PUT 200，回执 `runId=run-pkg-after-enable`、`sourceRefs` 数组、`object` 摘要齐全，窗口未重载（`__pkgMarker` 不变） |
| Supervisor 进程真实性 | 通过：4 个进程（backend/sidecar/browser/worker）初始全部 `ready`；后端 CIM `ExecutablePath` 实测等于解压目录 `resources/maxma/bun.exe`（初始 pid 12524） |
| Browser Bridge 独立重启 | 通过：诊断抽屉点击 `[data-process-restart="browser"]` 后 `browser-agent.json` `started_at` 更新、browser 状态恢复 `ready`，后端 pid 保持 12524 不变、窗口 `__pkgMarker` 不变 |
| 后端 UI 手动重启 | 通过：诊断抽屉点击后端重启按钮后经本地 IPC 拉起新 pid（13676）并回到 `ready`，4 项进程全 `ready`，窗口 `__pkgMarker` 不变、不重载，文档标题仍为最新同步值 |
| 后端外部崩溃自动恢复 | 通过：外部 `taskkill /pid 13676 /F` 强杀后 Supervisor 观测到 `restarting` 并自动拉起新 pid 25860，`restartCount` 增至 2，`/api/health` 恢复 200，窗口 `__pkgMarker` 不变、Electron 主进程未退出 |
| 双窗口统一读取与远端 patch DOM 同步 | 通过：主窗口演示面板与生产 popout 独立窗口（`?popout=1&pane=deck`）同时读到 `/api/docs/deck` revision=2 与非空 `/api/objects`；REST PUT（`runId=run-pkg-dual-sync`，revision 2）触发 `deck_project_patch` 广播后，两窗口真实 DOM 均渲染出新文本元素 `R16-PKG-DUAL-SYNC-MARK`（`mainDomSynced:true`、`popDomSynced:true`） |
| 第二窗口冲突回执 | 通过：popout 窗口以旧 `baseRevision:0` 写入返回 409，`receipt.conflict.currentRevision` 等于当前 revision=2 |
| Chromium IndexedDB v1→v2 升级 | 通过：真实 Chromium `maxma-decks` 从 v1 升 v2，旧记录 `legacy-idb-v1`（`revision:7`、标题 `V1旧演示`）完整保留，store `decks` 保留 |
| 真实面板删除会话 + SQLite 校验 | 通过：UI 会话列表 `[data-session-id]` 精确定位会话 S1（`d7ac0d0e4e054b379042e2cf87a6a485`），点 `删除会话` → `ConfirmDialog` 点「删除」，DELETE 200 后 S1 在 `materials/decks/session_decks/docs/objects/object_links/agent_runs/object_event_dedup` 8 张表行数全部为 0；对照会话 S2（`6ccc7a3327d942a882adb07d4da69f8b`）材料保留（`materials:1`，材料接口同样验证 S1 空、S2 非空）；前端 localStorage 会话缓存键清空，且防复活的删除墓碑 `maxma.deck.deleted.<S1>` 已写入；全程无未捕获页面异常（`packaged_no_uncaught_page_errors` 通过） |
| 安装包实测样本标识 | sessionId `d7ac0d0e4e054b379042e2cf87a6a485`；materialId `mat_my0hk365a8gf6u`；deckObjectId `deck:d7ac0d0e4e054b379042e2cf87a6a485`；canvasObjectId `canvas:d7ac0d0e4e054b379042e2cf87a6a485`；runIds `run-pkg-deck-init` / `run-pkg-canvas-init` / `run-pkg-after-enable` / `run-pkg-dual-sync`；删除后全部回执与计数已在脚本退出时复核并清理测试 `data/` |

# R17：统一运行时入口（后续统一入口阶段）

## 阶段跟踪

**状态：** `已完成`  
**完成度：** 100%  
**范围：** 统一 prompt、steer、cancel、session state、deck/canvas command 的运行时入口。

## 统一入口与接口设计

- 核心分派器：`bun-backend/src/services/runtime-entry.ts` 的 `RuntimeCommandEntry.execute(input): Promise<RuntimeCommandReceipt>`（单入口 `switch` 分派五类命令，统一 `try/catch` 兜底，命令完成后向 `SessionRuntimeRegistry` 写入 `runtime_command` 回放事件，可在 `/api/runtime/:sessionId/events` 按 `runId` 追溯）。
- 支持的 `kind`：`prompt`、`steer`（支持 `mode:"follow_up"` 与 `kind:"follow_up"` 别名）、`cancel`、`session_state`、`deck_command`、`canvas_command`（另支持 `kind:"surface_command", surface:"deck"|"canvas"` 别名）。

### 统一回执 RuntimeCommandReceipt

| 字段 | 说明 |
|---|---|
| `ok` / `sessionId` / `kind` / `completedAt` | 成功标志、会话 ID、规范化命令类别、完成时间戳 |
| `commandId` / `runId` | 本次命令唯一 ID / 关联运行 ID（prompt 默认关联 `turnId`，文档回执沿用 `toolRunId`） |
| `changed` / `revision` | 面板写命令标记与文档或 Runtime revision |
| `result` / `state` | 命令原始结果；`session_state` 返回合并后的引擎状态 + `runtime` 快照 + `runtimeStatus` |
| `materialIds` / `sourceRefs` | 面板命令回执的材料引用与来源列表（恒为数组） |
| `cancelled` / `duplicate` | 取消是否生效 / prompt 命中 `clientMsgId` 幂等去重 |
| `error` | `{ code, message, retryable }`；HTTP 映射：400 `INVALID_INPUT`/`INVALID_ACTION`、403 `PLUGIN_DISABLED`、404 `SESSION_NOT_FOUND`、409 `NOT_RUNNING`/`BUSY`、500 其他失败 |

### 挂载点（全部汇聚到同一 RuntimeCommandEntry）

| 入口 | 接入方式 | 兼容约束 |
|---|---|---|
| WS `chat` 的 prompt 下发与 `task_brief_execute` | `getRuntimeEntryForHub(hub).execute({ kind: "prompt", ... })` | 保留 WS 前置单连接 BUSY、限流、`client_msg_id` 幂等与模型解析富化 |
| WS `steer` / `follow_up` | `kind: "steer"`（按入站 type 传 mode） | 非运行态对 WS 静默不广播；RPC 结果广播 `collaboration_update` |
| WS `cancel` | `kind: "cancel"` | 简报阶段合成 `done(cancelled)`；活动回合先发 `answer(partial)` 再发 RPC `cancel` 并登记幂等 id（AG-IDEMPOTENCY-001） |
| REST `POST /api/runtime/:sessionId/commands` | 统一命令入口（支持全部 6 种 `kind` 与别名） | 限回环访问、显式白名单挑选字段、强制以路径 `sessionId` 为准、不开放 `allowBusy`；`MAXMA_RUNTIME_V2=off` 返回 503 |
| REST `GET /api/runtime/:sessionId/state` 与 `GET /api/sessions/:sessionId/state` | 均走 `kind: "session_state"` | 旧 `/api/sessions/:id/state` 顶层字段不变并附带 `runtime` 快照 |
| 前端 `RuntimeTransport`（loopback-http / remote） | `runtime.prompt`、`runtime.steer`、`runtime.cancel`、`runtime.sessionState`、`runtime.deckCommand`、`runtime.canvasCommand` | 统一走 `/runtime/:id/commands` 与 `/runtime/:id/state`，非 2xx 抛带完整回执的 `RuntimeTransportError` |

## 关键一致性规则

- **prompt 回合自洽**：WS `chat` 已预登记同 `turnId` 时直接复用；非预注册入口（REST / Transport）直接 `prompt` 时自动登记 `TurnState` 并执行 BUSY 互斥（409），RPC 立即失败时回收自建 `TurnState`，使随后的 `steer`/`cancel`/`session_state` 都能正确识别活动回合。
- **面板命令共用执行体**：`deck.ts`/`canvas.ts` 导出与 LLM 工具完全相同的 `runDeckCommand`/`runCanvasCommand`（含 `panelAbsent` 冷却、headless 回退与研究记录同步），`canvasCommand` 补充可选 `timeoutMs`；入口执行前检查插件启用状态与动作白名单（deck: create/read/apply/export/import/render/icons；canvas: read/apply/export）。
- **无新增 LLM 工具与提示词膨胀**：统一入口只作用于后端运行时与传输层，不改动任何工具 schema 或系统提示词。

## 验收证据与测试结果

- 单元与集成测试：`bun-backend/tests/runtime-entry-r17.test.ts`（12 项：prompt 参数与幂等/BUSY/失败回收、steer/follow_up 广播与错误、简报与活动回合取消顺序、session_state 合并、deck/canvas 面板回执通道与 headless 回退、插件停用与非法动作拒绝、REST loopback/kind/sessionId 防跨会话与状态码映射、WS 分支委托一致性）；`web/tests/runtimeTransportR17.test.ts`（2 项：六方法路径/请求体/鉴权映射与远端 409 完整回执透传）。
- 官方全量闸门 `bash scripts/verify-all-gates.sh`：输出「全部闸门通过」（27 项 PASS）。Sidecar `706 pass / 0 fail`（CORE 56 项覆盖率达标）、Backend `806 pass / 0 fail`（较 R16 收尾 +12）、Desktop `21 pass / 0 fail`、Web `719 pass / 0 fail`（较收尾 +2）；三端 `tsc`、ESLint、全部 UI 守卫与 bundle externals 检查通过。
- 真实 Electron 面板验收 `bun scripts/verify-runtime-entry-r17.mjs`：6 项全过（`ok:true`、`failures:[]`）。全程通过 HTTP 统一入口驱动、不手动调用前端桥方法：`session_state` 新旧路由均返回 Runtime 快照；`deck_command` create 在真实 DeckPane 执行、DOM 出现标记文本且 `/api/docs/deck` 落盘新标题（`revision:1`）；`surface_command` 别名读回同一面板文稿；`canvas_command` read 自动挂载真实画布面板并由真实控制器回执；空闲 steer 返回 409 `NOT_RUNNING`、空 prompt 返回 400 `INVALID_INPUT`、空闲 cancel 返回 200；事件回放包含对应 `runId` 的 `runtime_command` 信封。最终验收样本：sessionId `5560ad37c86240d9ad585236c1b1b436`、deckId `deck_wa9dpjtkjnfz`。
- 既有 R16 真机回归 `bun scripts/verify-workbench-r16.mjs`：25/25 通过（`ok:true`、`failures:[]`）。

## 真实模型与打包安装包实测（magpie / auto/deepseek-v4.1-flash）

- 验收脚本：`scripts/verify-runtime-entry-model-r17.mjs`（默认启动开发态 Electron 与源码后端；`--packaged <解压目录>` 直接启动正式 ZIP 解压出的 `MaxmaHere.exe`，`app.isPackaged=true`，最小 CDP 仅 `Runtime.evaluate`）。全程通过 HTTP 统一入口 `POST /api/runtime/:id/commands` 下发 `prompt`/`steer`/`cancel`/`session_state`，不手动调用工具；独立直连会话 WS 观察服务端广播帧。
- 实测结果：开发态 Electron 与两个相互独立、全新解压的正式 ZIP 安装包共三轮实测均 5/5 通过（`ok:true`、`failures:[]`）：

| 验证项 | 真实回执与观测证据 |
|---|---|
| 初始 `session_state` | 空闲态 `ok:true`、`is_idle:true`、模型与 `runtimeStatus` 字段齐全 |
| 真实 `prompt` 完成与面板渲染 | 显式 `options:{provider_id:"magpie",model_name:"auto/deepseek-v4.1-flash"}` 经入口应用模型（`session_state.model` 为 `{provider:"magpie",id:"auto/deepseek-v4.1-flash"}`）；真实模型回复「入口畅通」；经真实 UI 会话抽屉切换后聊天面板 DOM 渲染出该回复（`domRendered:true`） |
| 跨 WS/REST 幂等 | 同一 `clientMsgId` 在首轮完成后再次经 REST 下发返回 `ok:true, duplicate:true`，会话保持空闲未起新轮（共用 `seenClientMsgIds` Map） |
| 运行中 `steer` | 长文 prompt 运行中 `session_state` 显示 `runtimeStatus:"busy"` 且 `activeRunIds` 包含该 turnId；`steer` 返回 HTTP 200 `ok:true`、`runId===promptRunId`、`result:{ok:true,disposition:"queued"}`，WS 收到对应 `collaboration_update`（`status:"queued", mode:"steer"`）帧 |
| 运行中 `cancel` | 活动回合分支命中（取消回执 `runId===被中断回合 turnId`、`cancelled:true`）；WS 收到 `done` 帧，随后 `session_state` 恢复空闲（`activeRunIds:[]`、`is_idle:true`），历史接口 200 可读 |
| 三轮样本标识 | 安装包 A：sessionId `6927eb3d24394972a6c8db648e94036a`，prompt turnId `c3367fc7979f46deb06d8ad2f082774c`，steer/cancel turnId `b53c0829700b42b6866a73e1730b717d`；安装包 B：sessionId `662781a3435147db93faa8cca94148a0`，prompt turnId `2d7ff2a6b05341d1aabcaf6055d9b2a8`，steer/cancel turnId `8ca9e07cb1ff412f90399fb7fadd9ecd`；开发态：sessionId `7faf3882102b47dfbe2df8c68e580720` |

## 本轮实测发现并修复的问题

1. **统一 prompt 应用显式模型参数**：sidecar `rpcPrompt` 只消费 `images`/`thinking_level`，原先仅透传 `provider_id/model_name` 不会改变会话模型。新增 `bun-backend/src/services/prompt-model.ts`（`applyPromptModelSelection`），统一入口在传入 `provider_id`+`model_name` 时先经 `providers.yaml`/插件渠道解析并 `record.session.setModel`（支持注入 `applyPromptModel` 便于单测）；WS `chat` 已完成模型解析故只向入口传 `images/thinking_level` 避免重复 `setModel`。
2. **REST 与 WS 共享幂等 Map**：REST 入口原先默认自建 `seenClientMsgIds`，与 `chatHub.seenClientMsgIds` 不同引用。已从 `server.ts` 经 `AppRouteDeps`→`RuntimeRoutesDeps` 显式注入同一 Map，跨入口 `clientMsgId` 幂等实测生效。
3. **本地空轮次缓存与切换竞态的聊天同步修复**：
   - `web/src/hooks/chat/turnStore.ts`：`reconcileTurnsWithBackend` 去掉 `ch.turns.length===0` 早退（保留流式/审批/当前轮空闲守卫），并在重建与窗口合并后调用 `touch()` 通知 UI 刷新。
   - `web/src/hooks/useChat.ts`：切会话时只有非空缓存才走「缓存 + 后台校准」，无缓存或空数组缓存统一 `await loadHistoryFromBackend` 后同步 `bump`。
   - `web/src/hooks/chat/chatHistory.ts`：`loadHistoryFromBackend` 在 `await getMessages` 返回后复查 `ch.turns.length===0` 再追加，防止请求在途期间到达的实时轮次被重复追加。
   - 新增 `web/tests/reconcileEmptyTurns.test.ts`（3 项：空本地轮次拉取后端并通知 store、流式中守卫生效、历史加载竞态不重复追加）。

## 打包安装包产物与最终预算

- 官方构建链 `build-desktop-portable.ps1 -SkipDependencyInstall` 产出的正式包：`dist/electron-portable/MaxmaHere-2.8.16-portable-x64.zip`，大小 312,911,434 字节（298.4 MiB），SHA-256 `948b7155386c00da283b183b69fd8f313dcedd344eacaddaae79c9351508cb48`（与随包 `.sha256` 一致，已全新解压三轮实测使用）。
- 最终全量闸门 `bash scripts/verify-all-gates.sh`：27 项全部 PASS（Sidecar 706 pass / Backend 806 pass / Desktop 21 pass / Web 722 pass，全部 0 fail；CORE 56 项覆盖率达标；三端 `tsc`、ESLint 0 error、全部 UI 守卫通过）。
- 预算全部持平：默认工具 10 个 / 4,939 字符、deferred 11,226 / 968、单工具 901 / 描述 167、系统提示词 4,700 字符；类型债 Sidecar/Backend 0/0；文件体量棘轮通过（新增源码 `prompt-model.ts` 55 行，`runtime-entry.ts` <800 行）。

## 预算影响

| 项目 | R16 收尾基线 | R17 实测 | 变化 |
|---|---:|---:|---|
| 默认工具数 / 总描述字符 | 10 / 4,939 | 10 / 4,939 | 持平 |
| deferred 总字符 / 单 deferred 最大字符 | 11,226 / 968 | 11,226 / 968 | 持平 |
| 单工具最大字符 / 最大描述字符 | 901 / 167 | 901 / 167 | 持平 |
| 系统提示词字符 | 4,700 | 4,700 | 持平 |
| 类型债（Sidecar / Backend） | 0 / 0 | 0 / 0 | 持平 |
| 文件体量棘轮 | 1 个 >800 行文件在基线内 | 通过（新增 `runtime-entry.ts` <800 行，`deck.ts` 786 行未超线） | 持平 |

# 变更记录

| 日期 | 阶段 | 变更 | 记录人 | 证据 |
|---|---|---|---|---|
| 2026-12-23 | R11 | 建立后端 Runtime Registry、快照/事件回放 REST、前端 Runtime store 与 WS 重连恢复；旁路 Runtime 元数据保持旧事件兼容；增加有界缓存、真实 HTTP/WS/跨进程重启与删除清理验收 | OpenBitFun | `bun-backend/tests/session-runtime.test.ts`、`session-runtime-integration.test.ts`、`web/tests/sessionRuntime.test.ts`、前后端 tsc、token/file/type budget、`git diff --check` | 
| 2026-12-23 | R11 | 完成真实工作台验收：标题栏统一显示 Runtime 状态和事件序号；演示↔画布切换保持会话和面板保活；WS 中断时显示“重连中”，恢复后回到“已就绪”；回放失败写入前端回执并覆盖旧快照状态 | OpenBitFun | `web/src/components/workbench/WorkbenchHost.tsx`、`runtimeStatus.ts`、`web/tests/runtimeStatus.test.ts`、`web/tests/sessionRuntime.test.ts`；浏览器会话 `627f092f185c42aabd6905c3657eefee` |
| 2026-12-24 | R16 | 完成插件化边界、Supervisor 与传输抽象：MaxmaPlugin 契约与声明校验、9 内置及受信任目录插件统一注册、启停联动工具/Pane/对象/文档/能力并保留数据可恢复；Supervisor 管理四类进程健康、指数退避与上限告警，接入桌面 IPC/preload 与诊断抽屉；新增四种 RuntimeTransport；修复重启后未落盘 JSONL 会话的已有文档可访问性 | OpenBitFun | `bun-sidecar/tests/plugin-registry.test.ts`、`bun-backend/tests/plugin-registry-r16.test.ts`、`runtime-supervisor.test.ts`、`web/tests/runtimeTransport.test.ts`、`pluginRegistryR16.test.ts`；Sidecar 686/后端 785/Web 712 单测、Web build、token/file/type 预算与生成一致性检查；`bun scripts/verify-workbench-r16.mjs`（25 项全过，sessionId `1a54cda4cdb64f1c938ea8e21fb1c987`）与 `verify-ui-workbench.mjs` P1 通过 |
| 2026-12-24 | R11–R16 收尾 | 收尾核查统一迁移策略与总验收矩阵：补齐 6 个迁移开关代码读取与三态/回退语义、老库显式 ALTER TABLE 与原地升级保数据、`object_event_dedup` 无 session_id 重建、会话清理漏项与故障审计/诊断落盘、有 SQLite 产物但非 live 无 JSONL 会话的删除链路、Deck/Canvas IndexedDB v2 schemaVersion 与 revision 元数据、统一 SyncReceipt（顶层 sourceRefs/object、409 conflict、WS runId）与保存成功后再占去重键；修复文档 PUT 广播 `updatedAt` 一致性以保障双窗口远端 patch DOM 同步；清理 R11–R16 新增 UI 文件遗留的颜色/间距/排版守卫违规并补登 `capability-registry` 进 CORE 名单；同步修正文档预算脚本名笔误，32 项勾选完成（仅原文属后续统一入口阶段的运行时入口项按范围保留未勾选） | OpenBitFun | `bun scripts/verify-packaged-desktop-r16.mjs`（解压正式 ZIP 直跑 MaxmaHere.exe 16 项全过，sessionId `d7ac0d0e4e054b379042e2cf87a6a485`）、`bash scripts/verify-all-gates.sh` 全过（Sidecar 706/Backend 794/Desktop 21/Web 717 全 0 fail）、`verify-workbench-r16.mjs` 25/25 与 `verify-ui-workbench.mjs` P1 通过、预算棘轮全持平 |
| 2026-12-24 | R17 | 落地后续统一入口阶段：新增 `RuntimeCommandEntry` 统一分派 prompt/steer/cancel/session_state/deck_command/canvas_command，WS 四处分支与 REST `/api/runtime/:sessionId/commands`、`/state` 及旧 `/api/sessions/:id/state` 全部汇聚；非预注册 prompt 补 TurnState 登记与 BUSY 互斥；deck/canvas 命令与 LLM 工具共用 `runDeckCommand`/`runCanvasCommand`；前端 `RuntimeTransport` 六方法接入 HTTP 传输；回执统一含 runId/revision/materialIds/sourceRefs 并写入 `runtime_command` 事件回放 | OpenBitFun | `bun-backend/tests/runtime-entry-r17.test.ts`（12 项）、`web/tests/runtimeTransportR17.test.ts`（2 项）；`bash scripts/verify-all-gates.sh` 全过（Sidecar 706/Backend 806/Desktop 21/Web 719 全 0 fail）；`bun scripts/verify-runtime-entry-r17.mjs` 真实 Electron 6/6 通过（sessionId `5560ad37c86240d9ad585236c1b1b436`）与 `verify-workbench-r16.mjs` 25/25 回归通过；预算 13 项全持平 |
| 2026-12-24 | R17 补强 | 真实模型（magpie `auto/deepseek-v4.1-flash`）与打包安装包实测补强：统一 prompt 新增显式 `provider_id`/`model_name` 模型解析与 `setModel`（`prompt-model.ts`）；REST 入口与 WS 共用同一 `seenClientMsgIds` 实现跨通道 `clientMsgId` 幂等；修复前端聊天校准空本地轮次跳过、重建后未 `touch()`、切会话空数组缓存未同步拉后端与在途追加竞态；完成开发态 Electron + 两个独立全新解压安装包三轮真实模型 prompt/steer/cancel/session_state 实测 5/5 全过与 R16 25 项回归 | OpenBitFun | `bun scripts/verify-runtime-entry-model-r17.mjs`（dev 与 `--packaged` 三轮全过，sessionId `6927eb3d24394972a6c8db648e94036a`、`662781a3435147db93faa8cca94148a0`、`7faf3882102b47dfbe2df8c68e580720`）；`web/tests/reconcileEmptyTurns.test.ts` 3 项；`verify-all-gates.sh` 全过（Sidecar 706/Backend 806/Desktop 21/Web 722 全 0 fail）；`verify-workbench-r16.mjs` 25/25；正式 ZIP SHA-256 `948b7155386c00da283b183b69fd8f313dcedd344eacaddaae79c9351508cb48`；预算全持平 |
| 待填写 | - | 文档建立 | 待填写 | 本文件 |
