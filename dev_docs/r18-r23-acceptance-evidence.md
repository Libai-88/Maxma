# R18–R23 验收证据记录

本文件记录 R18–R23 六个阶段的最终验收命令、退出码、通过/失败计数、样本标识、性能对比、预算棘轮与正式打包安装包实测证据。计划文件 `.openbitfun/plans/r18-r23-roam-architecture-deepening.plan.md` 已同步回填台账状态、复选框、预算审批记录与证据栏；全部预算/变异基线文件保持未改动。

## 验收环境

- 平台：`win32 10.0.28000 x64`，CPU `AMD Ryzen 7 5800H with Radeon Graphics`，内存 `15.9 GB`
- Bun：`1.3.14`（`bun-sidecar/bun.exe` 与系统 PATH `bun` 同为 1.3.14）；Node 运行基准/预算脚本
- 代码基线：commit `6d3a700d` 工作树（含 R11–R17 既有未提交改动与 R18–R23 实现）

## 迁移开关与默认值核对

| 开关 | 当前默认值 | 可选值 | 回滚动作与实测覆盖 |
|---|---|---|---|
| `MAXMA_SESSION_WORKER_MODE` | `inprocess` | `inprocess` / `process` | 设为 `inprocess` 并在会话空闲后重启后端；双模式单测与 E2E 均通过。`process` 切默认需先批准 A/B 预算说明（见 R19 A/B 节） |
| `MAXMA_PLUGIN_SDK_STRICT` | `shadow` | `off` / `shadow` / `on` | 设为 `shadow` 或 `off`；`plugin-boundary.test.ts`、`plugin-hot-reload.test.ts` 三态实测覆盖 |
| `MAXMA_OBJECT_GRAPH` | `on` | `off` / `shadow` / `on` | 显式设为 `shadow` 或 `off`；`object-graph-atomic.test.ts`、`migration-switches-sidecar.test.ts`、`verify-shadow-r21.mjs` 实测覆盖 |
| `MAXMA_CONVERSATION_SEARCH` | `on` | `off` / `on` | 设为 `off` 后 `object_search` 退回纯对象检索并对会话检索优雅返回结构化失败；`conversation-search.test.ts` 覆盖 |
| `MAXMA_REMOTE_ACCESS` | `off` | `off` / `on` | 设为 `off` 并吊销远程设备令牌；`off` 下非 loopback 即使携带有效令牌也返回 403 `LOOPBACK_ONLY` |

---

# 官方全量门禁与预算棘轮（最终源码）

命令（仓库根 `MaxmaHere/` 执行）：

```text
bash scripts/verify-all-gates.sh
node scripts/check-token-budget.mjs
node scripts/check-type-budget.mjs
node scripts/check-file-size-budget.mjs
```

结果：`bash scripts/verify-all-gates.sh` 输出 `全部闸门通过`，退出码 `0`（完整日志 `artifacts/verify-all-gates-final.log`）。三个预算脚本退出码均为 `0`。

| 门禁项 | 结果 | 实测 |
|---|---|---|
| sidecar bun test | PASS | 763 pass / 0 fail（1 skip：POSIX chmod 用例在 Windows 按平台跳过，Windows icacls ACL 用例通过） |
| core coverage >=65% | PASS | CORE 名单 56 项全部 ≥65%，DEBT 8 项不低于各自下限，`kernel/` 无未分类模块（未新增未归类 kernel 模块） |
| sidecar tsc | PASS | 0 error |
| backend bun test | PASS | 827 pass / 0 fail |
| desktop bun test | PASS | 23 pass / 0 fail |
| web tsc | PASS | 0 error |
| web bun test | PASS | 726 pass / 0 fail |
| web eslint (changed) | PASS | 7 个目标文件 0 error |
| web build | PASS | vite built |
| 颜色/间距/排版/动效/毛玻璃/对比度/无紫/饱和度 8 项 UI 守卫 | PASS | 全部通过（对比度 116/116） |
| accent text lock | PASS | 227 个 tsx/css 主色仅做填充 |
| capabilities generated | PASS | `capabilities.generated.ts` / `panes.generated.ts` 与源一致 |
| 类型预算棘轮 | PASS | `bun-sidecar: 0`、`bun-backend: 0`（持平基线） |
| token 预算棘轮 | PASS | 13 项全过，工具 10 个 / 4,939 字符，系统提示词 4,700 字符 |
| backend bundle | PASS | `server.js` 7.9MB、`worker-bridge.js` 7.1MB，139 个外部运行时依赖校验通过 |
| 体量棘轮 | PASS | 3 个源码目录，1 个存量 >800 行文件未超基线，无新增超限文件 |

Token 预算 13 项实测对照（`scripts/token-budget-probe.mjs` 输出）：

| 指标 | 实测值 | 基线上限 | 判定 |
|---|---:|---:|---|
| `tool.count` | 10 | 10 | 持平 |
| `tool.totalChars` | 4939 | 4939 | 持平 |
| `tool.maxToolChars` | 901 | 901 | 持平 |
| `tool.maxDescriptionChars` | 167 | 167 | 持平 |
| `tool.deferredChars` | 11224 | 11226 | 下降 2 字符（未写基线） |
| `tool.deferredMaxToolChars` | 968 | 968 | 持平 |
| `systemPrompt.chars` | 4700 | 4700 | 持平 |
| `injection.contextItems` | 20 | 20 | 持平 |
| `injection.contextTextChars` | 8000 | 8000 | 持平 |
| `injection.annotationCommentChars` | 2000 | 2000 | 持平 |
| `injection.annotationQuoteChars` | 4000 | 4000 | 持平 |
| `injection.evolutionRules` | 3 | 3 | 持平 |
| `injection.evolutionContextChars` | 900 | 900 | 持平 |

基线完整性核验：`git diff --name-only -- dev_docs/token-budget-baseline.json dev_docs/file-size-baseline.json scripts/bench/mutation-baseline.json` 输出为空；类型预算基线文件同样未修改。

---

# R18 性能基准 A/B 与变异测试基线

## 1. `inprocess` 连续 3 次基准（干净临时数据目录）

命令：`node scripts/bench/run-bench.mjs --worker-mode inprocess --out artifacts/bench/r18-run-<n>.json`（`n=1,2,3`）

- 三次退出码均为 `0`，每次 `samples=5`，均打印 `全部指标在阈值内`，输出结构完整 `BenchReport` JSON：
  - `artifacts/bench/r18-run-1.json`：`paneSwitchP95Ms=15.3`、`remotePatchApplyP95Ms=25.1`、`idleRssMbPerActiveSession=2.88`
  - `artifacts/bench/r18-run-2.json`：`paneSwitchP95Ms=15.3`、`remotePatchApplyP95Ms=20.6`、`idleRssMbPerActiveSession=3.02`
  - `artifacts/bench/r18-run-3.json`：`paneSwitchP95Ms=13.2`、`remotePatchApplyP95Ms=25.6`、`idleRssMbPerActiveSession=2.57`
- 三次中位数基线已登记到 `scripts/bench/baseline.local-r18.json`（label `baseline-r18-median-of-3`）：

| 指标 | 三次中位数基线 | 既有绝对上限 | 判定 |
|---|---:|---:|---|
| `backendHealthMs.p50` | 3349 ms | - | - |
| `backendHealthMs.p95` | 3480.76 ms | - | - |
| `paneSwitchP95Ms` | 15.3 ms | ≤150 ms | 通过 |
| `remotePatchApplyP95Ms` | 25.1 ms | ≤300 ms | 通过 |
| `streamLongTasksOver50Ms` | 0 | - | - |
| `streamFrameGapP95Ms` | 6.4 ms | - | - |
| `idleRssMbPerActiveSession` | 2.88 MB | - | - |
| `promptRpcAckMsP95` | 32.27 ms | - | - |

## 2. `compare-bench.mjs` 自检（10% 容忍度）

| 命令 | 退出码 | 判定 |
|---|---:|---|
| `node scripts/bench/compare-bench.mjs scripts/bench/baseline.local-r18.json artifacts/bench/selfcheck-plus15.json` | 1 | 正确拦截：5 项 P95/RSS +15% 超出容忍上限，输出 `verdict=regression` |
| `node scripts/bench/compare-bench.mjs scripts/bench/baseline.local-r18.json artifacts/bench/selfcheck-plus5.json` | 0 | 正确放行：+5% 全部指标在容忍度内，输出 `verdict=pass` |

## 3. 变异检查基线（只升不降下限已锁定）

命令：`node scripts/bench/mutation-check.mjs`（退出码 `0`）

- 报告：`artifacts/bench/mutation-report.json`
- 锁定下限文件：`scripts/bench/mutation-baseline.json`（未修改）
- 覆盖 3 个核心纯逻辑模块，实测得分与基线完全一致：

| 模块 | mutants / killed | 得分（锁定下限） |
|---|---:|---:|
| `bun-sidecar/src/plugins/plugin-loader.ts` | 24 / 11 | 45.8% |
| `web/src/hooks/chatTurns.ts` | 30 / 21 | 70% |
| `web/src/lib/runbook.ts` | 30 / 17 | 56.7% |

---

# R19 会话级 Worker 独立进程隔离

## 1. 单元测试覆盖

- 随 Sidecar 全量测试执行：`763 pass / 0 fail`（含 `session-worker-bridge.test.ts` 7 pass / 0 fail、`session-worker-proxy-r19.test.ts`、`session-list-proxy-r19.test.ts`、Runner 池测试）。
- 已验证行为：
  - `session-bridge` 单会话归属拒绝：跨 `sessionId` RPC 返回错误不执行（`session-worker-bridge.test.ts` 实测「cross-session RPC rejected」）。
  - 父进程失联自动退出（watchdog 触发一次、stop 后不重复；真实子进程在父 pid 消失后优雅退出）。
  - 优雅 shutdown 清理 `dispose`、拒绝待定审批/计划并清理 broker pending；bundled `worker-bridge.js` 可被 `bun.exe` 独立直接运行。
  - `SessionWorkerRunner` 请求关联、超时、并发上限与无空闲可淘汰返回 `WORKER_POOL_FULL`、空闲回收不杀 busy 会话。

## 2. 专项端到端验收（`bun scripts/verify-session-worker-r19.mjs`）

命令：`bun scripts/verify-session-worker-r19.mjs`

- 退出码 `0`，结果 **21 pass / 0 fail**（完整输出 `artifacts/verify-r19-final.log`，报告 `artifacts/r19-session-worker-report.json`）。
- 关键样本与回执：
  - 后端 `backendPid=16132`；会话 A `203071c3453742c58166e19b5be215b5`（Worker `workerA=2452`），会话 B `11a079bf6a044db98161f3dc4a33d8f5`（Worker `workerB=7852`）——独立真实子进程 pid，非 backend 镜像。
  - 崩溃隔离：外部 `taskkill` 会话 A Worker（pid 2452）后，后端 `/api/health` 与会话 B 保持可用，后端 `hub.sessions` 不误报旧 A pid ready；会话 A 重试自动拉起 `newPid=10920` 并从 JSONL 恢复持久化历史（`reviveOk=true`、`messages` 200 含早期事实 `amber-falcon-42`）。
  - 空闲回收：设置 `MAXMA_WORKER_IDLE_TIMEOUT_MS` 短超时（5s）后 `idlePidA=21004` 退出（`alive=false`）；下次调用自动唤醒 `wakePid=21768` 并延续会话上下文。
  - 跨进程面板回执：`deck_command` 回执 `ok=true rev=7 runId=chat:203071c3453742c58166e19b5be215b5:07b621d00e4b48bab46bd7a9cbc27001 materialIds=["mat-panel-a1"]`，B 会话伪造回执不串台；`canvas_command` 回执 `ok=true rev=4 materialIds=["mat-canvas-a2"]`。
  - 审批与 steer/cancel：`ask_user` WS 提问与 `user_response` 路由回 Worker 完成模型回合（`toolResults=1`）；运行中 `steer` 命中 Worker（`runId=c06f2c5c2dc848d6aa0decc1349f0530`）；`cancel` 中止流（`cancelOk=true stubAborts=1`）；慢流 prompt 立即 ack。
  - 进程内 shell：`status=200 exit=0`；删除会话 B 后对应 Worker 子进程退出且不在池列表；后端重启后从磁盘恢复并拉起新 Worker。
  - 退出清理：`seen=5 survivors=0`，全部 Worker 子进程退出无孤儿。

## 3. Supervisor 真实进程健康替代 follower 镜像

- `MAXMA_SESSION_WORKER_MODE=process` 时 Electron Supervisor 经 `worker-supervisor-client.cjs` 通过 loopback `/api/supervisor/workers` 读取真实 pid/status/restartCount 明细并下发重启；进程池不可达时按过渡态 `starting` 呈现（持续超 15s 判 `failed`），可达性翻转立即触发 `refreshHealth` 推送 UI。
- 单测：`desktop/tests/worker-supervisor-client.test.mjs`（2 项新增，desktop 总计 `23 pass / 0 fail`）。
- 实测：打包 `process` 模式下手动从 UI 重启后端、外部 `taskkill` 崩溃后端自动退避恢复，进程列表 4 行均回到 `ready`（见下方打包证据）。

## 4. 真实 Electron 面板与正式 ZIP `process` 模式回归

| 场景 | 命令 / 环境 | 结果 | 样本 |
|---|---|---|---|
| dev 真实 Electron `inprocess` | `bun run scripts/verify-workbench-r16.mjs` | 25/25 PASS，exit 0，`consoleErrors=[]` | `sessionId=ef0bf3e305924437a89263d62e66ba29`，`materialId=mat_my13v1gxnl0j7c` |
| dev 真实 Electron `process` | `MAXMA_SESSION_WORKER_MODE=process bun run scripts/verify-workbench-r16.mjs` | 25/25 PASS，exit 0，`consoleErrors=[]` | `sessionId=f6a35af4f35542a09772988d837354fa`，`materialId=mat_my13vprcugfmq5` |
| 正式 ZIP `process` | `MAXMA_SESSION_WORKER_MODE=process bun scripts/verify-packaged-desktop-r16.mjs <解压目录>` | 16/16 PASS，exit 0（脚本 16 项打包检查全过） | `sessionId=84d019960e4844858d6e6702982ed9d7`，删除会话后 SQLite 级联行清零、无孤儿进程 |
| 正式 ZIP 默认模式 | `bun scripts/verify-packaged-desktop-r16.mjs <解压目录>` | 16/16 PASS，exit 0 | `sessionId=63e00009cc6145abb6f32e6eee3eb9f8`，双窗口 patch 同步 revision 2 |

日志：`artifacts/dev-r16-inprocess-final.log`、`artifacts/dev-r16-process-final.log`、`artifacts/pkg-final-r16-process.log`、`artifacts/pkg-final-r16-default.log`。

## 5. `process` 与 `inprocess` 对照 A/B（安静机器，各 5 样本窗口）

- `inprocess` 基线：`scripts/bench/baseline.local-r18.json`（三次中位数）。
- `process` 当前值：最终代码连续 2 轮基准 `artifacts/bench/r19-process-run-1.json`、`r19-process-run-2.json`（两轮退出码均 `0`、内部阈值全过），中位数写入 `artifacts/bench/r19-process-median.json`。
- 对比报告：`artifacts/bench/r19-process-compare.json`、`artifacts/bench/r19-process-vs-inprocess.md`。

命令：`node scripts/bench/compare-bench.mjs scripts/bench/baseline.local-r18.json artifacts/bench/r19-process-median.json`（退出码 `1`，`verdict=regression`）

| 指标 | `inprocess` 基线 | `process` 中位数 | 变化 | 10% 容忍判定 |
|---|---:|---:|---:|---|
| 冷启动健康 p50 | 3349 ms | 3224.67 ms | -3.71% | 通过 |
| 冷启动健康 p95 | 3480.76 ms | 3306.315 ms | -5.01% | 通过 |
| Pane 切换 P95 | 15.3 ms | 16.25 ms | +6.21% | 通过（≤150 ms） |
| 远端 patch 应用 P95 | 25.1 ms | 23.35 ms | -6.97% | 通过（≤300 ms） |
| 流式长任务 >50ms | 0 | 0 | 0 | 通过 |
| 流式帧间隔 P95 | 6.4 ms | 6.2 ms | -3.13% | 通过 |
| 单会话空闲 RSS | 2.88 MB | 135.445 MB | +132.57 MB / +4602.95% | **超出 10% 容忍（上限 3.17 MB）** |
| prompt→首 token P95（`promptRpcAckMsP95`） | 32.27 ms | 49.4 ms | +17.13 ms / +53.08% | **超出 10% 容忍（上限 35.5 ms）** |

原因与处理：独立 Bun Worker 子进程每个常驻约 132MB 私有 RSS（10 个活跃会话约 +1.3GB），跨进程 IPC 与冷启动首次拉起使首 token P95 增加约 17ms。按计划默认保持 `MAXMA_SESSION_WORKER_MODE=inprocess` 不变；如需将默认切为 `process`，须用户明确批准上述 RSS/首 token 延迟开销。

---

# R20 插件 v1 契约边界与开发者工具链

## 1. 单元与后端路由测试

- Sidecar 目标测试文件集合（`plugin-boundary.test.ts`、`plugin-cli.test.ts`、`plugin-hot-reload.test.ts`、`plugin-sdk-v1.test.ts`、`plugin-security.test.ts` 连同 R21/R22 目标文件一次运行）：**50 pass / 0 fail / 1 skip（POSIX chmod 平台跳过）**；全量 Sidecar 套件 **763 pass / 0 fail**。
- Backend 目标测试（`plugin-reload-r20.test.ts`、`workbench-presence-r21.test.ts`、`remote-auth-r23.test.ts`）：**12 pass / 0 fail**；Backend 全量 **827 pass / 0 fail**。
- 逐条对应验收项：
  - `plugin-boundary.test.ts`：合法目录内相对导入、`file:` URL 目录内文件、公开 SDK 子路径、`node:`/`bun` 内置、声明依赖白名单放行；`../../bun-backend/src/...`、兄弟插件私有文件、绝对路径宿主 `src/`、未声明裸包与外部 URL 均判 `PLUGIN_IMPORT_FORBIDDEN` 并给出具体文件与行号。
  - `plugin-security.test.ts`：POSIX 纯函数 0700/0755/0750 放行、group/other 可写拒绝（真实 chmod 用例仅 POSIX 执行）；Windows 下真实 `icacls` ACL 解析与非本用户可写拒绝、当前用户私有目录放行（`SystemRoot/System32/whoami.exe` 绝对路径取真实用户 SID，避免 Git Bash MSYS `whoami` 干扰），测试全过。
  - 插件 secrets 命名空间：同键名跨插件互不可见、非法 id/键拒绝、AAD 绑定插件 id 解密隔离、数据库行与库文件字节均不含明文；SDK 上下文不暴露全局环境变量明文读取接口。
  - `testPlugin` 与 SDK v1：`plugin-sdk-v1.test.ts` 在独立 registry 注册示例插件并执行工具返回正确 `MaxmaToolResult`。
  - 单插件热重载原子性（`plugin-hot-reload.test.ts`）：新版本注册失败或导入失败时旧实例、旧工具与旧状态全部保留；成功时原子替换工具/Pane/能力贡献并返回 diff，无重复注册、其他插件不受影响。

## 2. `MAXMA_PLUGIN_SDK_STRICT` 三态

- 单测与后端路由测试全覆盖（`off` 不做边界检查照常加载；`shadow` 默认照常加载但记录 `PLUGIN_IMPORT_FORBIDDEN` 含文件名诊断；`on` 拒绝越界插件并给出明确原因，其他健康插件与核心进程不受影响、已打开文档保持可读）。`plugin-reload-r20.test.ts` 后端路由验证重载接口成功与冲突回执。

## 3. CLI 端到端与打包插件启停/重载

- CLI 实测与自动化用例 `plugin-cli.test.ts`（均通过）：
  - `bun scripts/plugin-cli.mjs new <父目录>/<id>` 生成插件目录（目录名须等于 `manifest.id`）。
  - `bun scripts/plugin-cli.mjs check <插件目录> --json`：合法目录退出码 `0`。
  - 向入口 `index.mjs` 注入 `import internalThing from '../../bun-backend/src/db/core'` 后再次 `check --json`：退出码 `1`，JSON 诊断含 `PLUGIN_IMPORT_FORBIDDEN` 与文件名 `index.mjs`。
  - 修回后插件可被 `plugin-loader` 实际加载并注册工具；`plugin-cli.mjs reload` 走 loopback 接口成功退出 `0` 打印 diff、失败退出 `1`。
- 正式安装包实测（`verify-packaged-r23.mjs` 在最终 ZIP 全新解压目录执行）：外部插件 `pkg_r23_ext` 热重载接口返回 HTTP `200`、`ok:true`、`status:"loaded"`、`active:true`；`verify-packaged-desktop-r16.mjs`（默认与 `process` 各 16/16）验证内置/外部/不兼容插件识别、越界依赖保护、UI 启停 deck 插件后文档禁写与文档保留、依赖冲突反馈、外部插件工具随启停变化且重开后恢复可写回执。

---

# R21 对象图主事实源与活对象上下文

## 1. 默认 `on`、同事务原子回滚与回滚开关实测

- `graph-mode` 默认 `MAXMA_OBJECT_GRAPH=on`；`object-graph-atomic.test.ts`（6 pass）与 `migration-switches-sidecar.test.ts`（12 pass）覆盖：
  - `graphMode defaults to on and explicit shadow/off still override`：显式 `shadow`/`off` 行为与改造前一致。
  - `doc save rolls back docs row when syncDocumentObject fails in projection (same transaction)`：注入 `syncDocumentObject` 抛错时 `saveDocument` 返回未保存且 `docs` 表不出现新 revision（同事务回滚）；材料投影失败同理回滚材料行，`shadow` 保留源写入。
  - `graph off skips projection even when objects table is unusable and documentReceipt returns {}`：`off` 下不写投影仍正常保存 `docs`，`documentReceipt` 返回 `{}`。
  - `on mode lazy-backfills legacy docs rows without resurrecting tombstones and keeps session isolation`：历史「有 docs 无 objects」行首次 `on` 读取按懒回填规则补齐，不复活 tombstone、跨会话隔离、孤儿 `object_links` 清理。
  - 旧库原地升级不删表不丢行（`migration-switches-sidecar.test.ts` 首项）。

## 2. `shadow` 对账门禁报告

- 命令：`bun scripts/verify-shadow-r21.mjs`（双会话/双窗口异步并发写 deck + canvas + 材料并 readThrough 对账），退出码 `0`。
- 报告 `artifacts/r21-shadow-report.json`：
  - `mode: "shadow"`
  - `checks: 506`（`getObjectGraphShadowStats().checks` 可读取且 >0）
  - `mismatches: 0`（`lastMismatchAt: null`，`ok: true`）

## 3. presence 节流、TTL 过期与回执

- `bun-backend/tests/workbench-presence-r21.test.ts` 与前端节流测试（全量 Web 726 pass 内）验证：
  - `PUT presence` 后 `GET /api/runtime/:id/state` 与统一入口 `session_state` 命令返回对应 `objectId`/`selectedIds`（含长度截断保护）。
  - 超过 TTL（约 5s）无心跳自动过期消失；会话删除后 presence 清理。
  - 纯内存易失状态不落 SQLite 业务表，不参与文档 revision 冲突判定。
- 正式 ZIP 实测回执（`verify-packaged-r23.mjs` 在 `on` 默认下读取）：
  - `sessionId=1df16bd4b80c4290b32ebebbeec1569a`，presence 回执 `{"pane":"deck","objectId":"deck:lan-r23-obj","selectedIds":["slide-a","slide-b"],"selectionText":"远程选中片段","updatedAt":1798089052601}`。

## 4. 真实 Electron 双窗口 + 正式 ZIP 并发同步

- 正式 ZIP 全新解压目录 `verify-packaged-desktop-r16.mjs` 在默认 `on`（`inprocess` 与 `process` 各 16/16 通过）下：
  - `dual_window_unified_read_and_remote_patch_dom_sync=true`：双窗口统一读取与远端 patch DOM 同步，`mainDomSynced=true`、`popDomSynced=true`。
  - `dual_window_conflict_receipt_from_second_window=true`：第二窗口冲突写入返回冲突回执与当前 revision。
  - `packaged_real_ui_session_delete_cleans_sqlite_keeps_other_session=true`：目标会话 `materials/decks/docs/objects/object_links/agent_runs/object_event_dedup` 全部清零，对照会话 `objects` 保留，`totalLinks=0`（无孤儿链接）。
- 打包样本（默认模式）：`sessionId=63e00009cc6145abb6f32e6eee3eb9f8`、`deckObjectId=deck:63e00009cc6145abb6f32e6eee3eb9f8`、`canvasObjectId=canvas:63e00009cc6145abb6f32e6eee3eb9f8`、`patchRunId=run-pkg-dual-sync`、`patchRevision=2`、崩溃自愈 `pidBeforeCrash=6420 → newPid=26376`（`restartCount=2`，窗口未重载）。

---

# R22 Agent 上下文自检索与研究自主闭环

## 1. 单元测试覆盖

- `bun-sidecar/tests/conversation-search.test.ts`：14 pass / 0 fail；新增 `bun-sidecar/tests/conversation-search-compaction.test.ts`：2 pass / 0 fail（压缩后按分支完整时间线检索早期消息；既有工具默认行为不变）。
- 覆盖验收点：关键词命中早期对话、游标向前翻页不重复、只检索本 `sessionId` 不串会话、大 base64 图片块不进入 snippet、compaction entry 处理符合真实引擎结构；`object_search` 不传 `kind` 时结果与改造前一致（原测试全过）；`MAXMA_CONVERSATION_SEARCH=off` 优雅降级返回结构化失败不抛异常。
- 检索链路实现说明：`object_search(kind="conversation")` 经 `getSessionTimeline` 读取会话分支完整消息时间线（含压缩前历史），并与落盘持久化消息取更长者；命中结果中若存在非 `toolResult` 消息则过滤工具回显噪声，保持游标单调性。

## 2. Token 预算零增长

- `node scripts/check-token-budget.mjs` 退出码 `0`，13 项实测值全部 ≤ 基线（详见前文 13 项对照表）：`tool.count=10`、`tool.totalChars=4939`、`tool.deferredChars=11224`（≤11226）、`systemPrompt.chars=4700`。复用既有 `object_search` 工具，未新增常驻工具或描述膨胀。

## 3. 真实模型长会话端到端（正式 ZIP 全新解压目录直跑 `MaxmaHere.exe`）

- 脚本：`bun run scripts/verify-conversation-search-r22.mjs --packaged D:\Maxma\MaxmaHere\artifacts\pkg-unzip-final`
- 报告：`artifacts/r22-packaged-final-report.json`（`ok: true`，8/8 检查通过，`failures: []`），完整日志 `artifacts/pkg-final-r22.log`。
- 流程与结果（不手动调工具，由真实模型自主决策）：
  1. 第 1、2 轮写入早期事实「极光密钥代号 7749」「琥珀研究编号 5521」，确认未调用记忆工具（`earlyMemTools=[]`）。
  2. 填充长上下文并触发真实上下文压缩（`compactionCount=1`），重启应用后 `permissionMode=auto` 保留，提问依赖第 1–2 轮细节的问题。
  3. 模型自主先 `tool_search` 再调用 2 次 `object_search(kind="conversation")`：
     - query 1：`{"kind":"conversation","limit":20,"query":"极光密钥"}`
     - query 2：`{"kind":"conversation","limit":20,"query":"琥珀研究编号"}`
  4. `agent_runs` 中两次 `object_search` run 均 `state='succeeded'`：
     - runId 1：`chat:c145c31d828f485f93c278f8136f63a8:call_00_Fe3EAhlJKnK9iDRTPpC02501`
     - runId 2：`chat:c145c31d828f485f93c278f8136f63a8:call_01_FW6Q1VdFwEOaG5qR1KNq1273`
  5. 最终回答命中两个早期关键值（检索耗时 6074 ms）：
     > 检索到本会话更早的对话内容：第 1 轮「极光密钥代号」：极光-**7749**；第 2 轮「琥珀研究编号」：琥珀-**5521**。所以两个 4 位数字是：**7749** 和 **5521**。
  6. 真实 Electron 聊天面板 `document.body.innerText` 渲染包含 `7749` 与 `5521` 的回答（`real_electron_ui_renders_answer=true`）。
  - 会话样本 `sessionId=c145c31d828f485f93c278f8136f63a8`（材料联动会话 `materialSessionId=347ce261e0e249a0945c2a944afd9227`）。

## 4. 材料优先研究联动实测（同一正式 ZIP 安装包内）

- 预先存入来源 URL 对应的材料 `materialId=mat_my13th6qlmbhou`（本地 HTTP 计数服务器模拟原网页来源，环境 `auto` 权限），追问材料细节。
- 模型工具轨迹（`agent_runs`）依次为：`tool_search`（succeeded）→ `material_list`（succeeded，`materialIds=["mat_my13th6qlmbhou"]`）→ `material_get`（succeeded，`materialIds=["mat_my13th6qlmbhou"]`）。
- 最终回答正确给出报告中的坐标编码字符串与海拔 **2846 米**（以及岩性花岗岩）。
- 来源重抓校验：`sourceHits=0`（本地来源 HTTP 服务器收到 0 次请求）、`netRunCount=0`（无 `web_fetch`/`web_search`/`material_research` 运行）——已缓存材料零重复抓取。

---

# R23 远程准入与真实远程运行时

## 1. 单元测试（Backend `bun-backend/tests/remote-auth-r23.test.ts`，6 pass / 0 fail；含于 Backend 827 pass 全过）

| 测试用例 | 覆盖验收点 |
|---|---|
| 配对码→兑换→哈希落盘（SQL 与库文件字节均无明文）→单次使用→过期→吊销立即失效 | 配对码单次有效、明文只出现一次、SHA-256 哈希落库、过期拒绝、吊销下一请求即拒绝 |
| 单 IP 每分钟 >5 次错误配对码触发 429 限流 | 错误配对码超 5 次/分钟返回 HTTP 429 |
| scope 负向：runtime:read 只能 session_state；完整远程 token 不能删会话/读文件/shell/读配置/换本机 token | `runtime:read` 调 `session_state` 成功、写操作 403；完整远程 token 调删除会话/文件读取/shell/读 `providers.yaml` 明文/`/api/auth/token` 全部被拒绝 |
| Host 准入与 `MAXMA_REMOTE_ACCESS` 开关 | `on` 下允许 Host + 有效 token 通过，伪造 `localhost` 或攻击者域名拒绝；`off` 下有效设备令牌非 loopback 仍 403 |
| WS 升级主体解析与消息 scope | WS 子协议/Bearer 设备令牌握手鉴权，只读连接禁写消息 |
| 审计落盘不含明文 | 鉴权失败、scope 越权、配对成功与吊销均写 `audit_log.jsonl`，日志不含明文 token/配对码 |

## 2. `RemoteRuntimeTransport` 前端单元测试

- `web/tests/remoteRuntimeTransportR23.test.ts`：**2 pass / 0 fail**（全量 Web 726 pass 内）。
- 覆盖：六方法 HTTP 调用、401/403/业务 `error.code` 错误码透传、WS 子协议传 token（浏览器兼容）、断线重连期间产生的事件经 `/runtime/:id/events?after=&epoch=` 回放补齐且不乱序不重复、`close()` 清理。

## 3. 正式 ZIP 全新解压目录真机多源地址实测（非 `127.0.0.1`）

- 正式 ZIP：`MaxmaHere-2.8.16-portable-x64.zip`
  - 大小：`300.5 MB`
  - SHA-256：`8d5f64740f7cec56524cccd18458a7abe3741418cbb18d9982bdb42abd8dfc67`（与 `.sha256` 文件核对一致，`Get-FileHash` 匹配）
  - 全新解压目录：`D:\Maxma\MaxmaHere\artifacts\pkg-unzip-final`（PowerShell `Expand-Archive` 解压后首次运行）
  - 包内后端可执行文件：`D:\Maxma\MaxmaHere\artifacts\pkg-unzip-final\resources\maxma\bun.exe`（已验证存在并由 Supervisor 拉起）；独立 Worker 入口 `resources/maxma/worker-bridge.js` 存在。
  - `data/`：各验收脚本默认在启动前/结束后清理 `data/` 目录，测试工作区与 token 不外留。
- 本机非回环局域网 IP：`10.83.47.132`（请求 socket `remoteAddress` 为真实 `10.83.47.132` 非 `127.0.0.1`）。
- 命令（cwd `web`）：`../bun-sidecar/bun.exe run ../scripts/verify-packaged-r23.mjs --app-dir D:\Maxma\MaxmaHere\artifacts\pkg-unzip-final`
- 结果：退出码 `0`，**15/15 PASS，`ok=true`**（报告 `artifacts/packaged-r23-report.json`，日志 `artifacts/pkg-final-r23.log`）。

15 项结果与安全负向回执：

| 检查项 | 结果 | 实测回执摘要 |
|---|---|---|
| `packaged_default_binds_loopback_only` | ✓ | 默认只绑回环；从 `http://10.83.47.132:<port>` 连接被拒绝（refused=true） |
| `packaged_remote_off_lan_403_even_with_valid_token` | ✓ | 默认 `off` 下 LAN 访问统一命令入口 HTTP 403 `LOOPBACK_ONLY`，health 亦 403 |
| `packaged_pair_exchange_over_lan_ip` | ✓ | 经局域网 IP 配对码兑换设备 token HTTP 200 |
| `packaged_lan_forged_host_rejected` | ✓ | 伪造 `Host: unknown.attacker.example` 与 `Host: localhost` 均 403 `HOST_NOT_ALLOWED` |
| `packaged_local_token_not_accepted_from_lan` | ✓ | 本机全权 token 在非 loopback 来源使用返回 401 |
| `packaged_remote_session_state_via_transport` | ✓ | `RemoteRuntimeTransport` 持设备 token 调 `session_state` 成功 `ok:true` |
| `packaged_presence_visible_in_remote_session_state` | ✓ | 远程读到 presence（`objectId=deck:lan-r23-obj`、`selectedIds` 完整） |
| `packaged_remote_prompt_and_ws_events_over_lan` | ✓ | 远程 `prompt` 成功，`runId=a6796b5a4f3b4239a005e0b36d414ea1`，WS 收到 8 个事件且序号单调不减 |
| `packaged_process_worker_real_pid` | ✓ | 远程会话在独立进程 Worker 内运行：`sessionId=1df16bd4b80c4290b32ebebbeec1569a` 对应 `workerPid=21748`，另一会话 `e512cd32042a4a7c841d93671b97b26c` 对应 `pid=14092` |
| `packaged_remote_negative_sensitive_endpoints` | ✓ | 远程调用删除会话 `delStatus=403`、shell `shellStatus=403` |
| `packaged_session_delete_kills_worker_pid` | ✓ | 本机删除对应会话后 Worker `pid=4088` 退出（`aliveAfter=false`） |
| `packaged_revoke_immediate_error_code_passthrough` | ✓ | 吊销设备后下一请求立即失败，前端 `RemoteRuntimeTransport` 原样收到错误码 `REMOTE_TOKEN_REVOKED` |
| `packaged_external_plugin_hot_reload` | ✓ | 插件重载 HTTP 200 `ok:true` |
| `packaged_audit_recorded_without_plaintext_secret` | ✓ | `audit_log` 含 `remote_admission_denied`、`remote_pair_succeeded`、`remote_auth_failed`、`remote_scope_denied`、`remote_device_revoked`，且不含明文 token/配对码 |
| `packaged_no_orphan_worker_after_app_exit` | ✓ | 退出应用后 Worker `pid=21748` `alive=false`，无孤儿 bun 子进程 |

- 本机回环无需 token 的既有前端：正式 ZIP `verify-packaged-desktop-r16.mjs` 在 `MAXMA_REMOTE_ACCESS` 默认 `off` 下完整 UI 操作 16/16 通过、dev Electron 25/25 通过，本机回环链路不受影响。
- 部署说明文档：`docs/remote-access.md`（反代 TLS 终止 Caddy/Nginx 配置示例含 `Host` 与 `Upgrade` 头透传、私有网/WireGuard/SSH 隧道明文边界、防火墙访问控制责任说明；不宣称 OS 级网络沙箱），设置页远程访问管理卡片 `web/src/components/settings/RemoteAccessSection.tsx` 已挂载。

---

# 统一迁移检查项核对

| 检查项 | 证据结论 |
|---|---|
| 新开关三种取值/回退路径有自动化测试，不仅测开启态 | 已通过：`migration-switches-sidecar.test.ts`（12 pass）、`object-graph-atomic.test.ts`（6 pass）、`plugin-boundary`/`plugin-hot-reload`/`conversation-search`/`remote-auth-r23` 测试均覆盖 `off`/`shadow`/`inprocess`/`off` 等回退态，并在真实后端/打包实测中验证默认回退行为 |
| 旧数据与旧库原地升级不删表不丢行；新表只增不改旧列语义 | 已通过：`migration-switches-sidecar.test.ts` 原地升级保留旧行测试；远程仅新增 `remote_devices` 表与哈希索引、不改 `auth_tokens`；IndexedDB v1→v2 升级保留旧演示记录（打包 `real_chromium_indexeddb_v1_to_v2_upgrade_preserves_records`） |
| 进程模式切换与回滚不留孤儿 bun 子进程 | 已通过：R19 E2E `seen=5 survivors=0`；正式 ZIP R23 的 `packaged_session_delete_kills_worker_pid` 与 `packaged_no_orphan_worker_after_app_exit` 验证删会话与应用退出后 Worker pid 均 `alive=false` |
| 插件严格模式拒绝插件不影响核心进程与其他健康插件，已打开文档保持可读 | 已通过：`plugin-hot-reload.test.ts` `on` 用例 + dev/打包 R16 `failing_plugin_isolated_without_crashing_core`、`disabled_deck_doc_unavailable_but_intact_and_write_blocked` |
| 对象图默认 `on` 前有 `shadow` 零不一致实测记录，同事务回滚测试通过 | 已通过：`checks=506 mismatches=0`；`object-graph-atomic.test.ts` 同事务回滚测试通过 |
| 远程功能默认关闭，`off` 安全负向与旧行为一致；开启后凭据无明文落库 | 已通过：打包 `off` 下 LAN 403 `LOOPBACK_ONLY`、LAN 拒绝本机 token 401；SQL 与库文件字节断言无明文 token |
| 会话删除级联清理：Worker 退出、broker 待定清账、远程关联清理 | 已通过：删会话联动 Worker 终止、Worker dispose 清理 pending broker/审批（`session-worker-bridge.test.ts`）、正式 ZIP 删会话后 SQLite 多表与 `object_links` 清零、远程 presence 随会话清理 |

## 验收台账回填与用户确认结论（补充）

1. **`MAXMA_SESSION_WORKER_MODE` 默认保持 `inprocess`（用户已确认）**：`process` 模式功能与稳定性验收全部通过（单测、21 项进程 E2E、dev 25 项与打包 16 项回归全过），但 A/B 对比中单会话空闲 RSS 增加约 132.6 MB（每会话独立 Bun 进程固有开销），首 token P95 从 32.27 ms 增至 49.4 ms（+53.08%），超出 10% 容忍阈值。两项已在计划「预算变更审批规则与记录」与 R19 证据栏登记为「已说明、待批准」，默认保持 `inprocess`；需要切换到 `process` 的用户可显式设置环境变量。
2. **计划台账回填状态**：计划内 R18/R20/R21/R22/R23 已标记 `已完成`（100%）并附证据；R19 为 `进行中`（88%，7/8 复选框勾选），未勾选项为 A/B 对比第 247 条（附「已说明、待批准」标注），变更记录已追加 2026-12-24 条目。
