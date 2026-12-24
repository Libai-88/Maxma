# scripts/bench — 性能基准 A/B 与变异测试

仓库根没有 `package.json`，三个入口直接用 `node` 运行（Node ≥ 22，需要能解析到仓内
`bun-sidecar/bun.exe`、`desktop/node_modules/electron`）。

| 命令 | 说明 |
| --- | --- |
| `node scripts/bench/run-bench.mjs` | 采一份 `BenchReport`（默认写 `scripts/bench/last-report.json`） |
| `node scripts/bench/compare-bench.mjs <baseline.json> <current.json>` | A/B 对比，退化退出码 1 |
| `node scripts/bench/mutation-check.mjs` | 变异测试，检出率低于基线下限退出码 1 |

## 1. run-bench.mjs

```
node scripts/bench/run-bench.mjs [--out <file>] [--samples <n>]
     [--worker-mode inprocess|process] [--label <name>]
```

- `--samples <n>`（默认 5，1–20）：冷启动样本数与 prompt 往返样本数；patch 样本数取
  `max(5, n)`。报告里的 `samples` 字段记的就是它。
- `--worker-mode` 通过 `MAXMA_SESSION_WORKER_MODE` 透传给后端子进程，用于进程内/独立
  worker 两种拓扑的 A/B。当前后端只把该变量转交下去，拓扑由后端自身决定。
- `--label` 写进报告的 `label` 字段，便于区分同一台机器上的多份样本。

隔离与清理：每次运行都在 `os.tmpdir()` 下新建数据目录、工作区目录与 Electron
`userData` 目录；端口全部用 `0` 临时端口；结束（含异常）时 `taskkill /T /F` 兜底结束
后端与 Electron 子进程树并删除临时目录（`KEEP_TEMP=1` 可保留现场）。

模型侧不访问外网：脚本在 `127.0.0.1` 上起一个 OpenAI 兼容 stub（`GET /v1/models` +
`POST /v1/chat/completions` 的 SSE 流），并把临时数据目录的 `api/data/providers.yaml`
写成只含该渠道的配置（`provider_type: openai-completions`）。因此所有 token 都由 stub
产出，无外部 key、无额度消耗、可离线重复。

### BenchReport

```json
{
  "schemaVersion": 1,
  "commit": "6d3a700d",
  "machine": { "platform": "win32 10.0.28000 x64", "cpu": "AMD Ryzen 7 5800H with Radeon Graphics", "memoryGb": 15.9 },
  "samples": 5,
  "label": "baseline-r18",
  "workerMode": "inprocess",
  "metrics": {
    "backendHealthMs": { "p50": 3477.5, "p95": 3615.04 },
    "paneSwitchP95Ms": 13.9,
    "remotePatchApplyP95Ms": 22.1,
    "streamLongTasksOver50Ms": 0,
    "streamFrameGapP95Ms": 6.2,
    "idleRssMbPerActiveSession": 1.93,
    "promptRpcAckMsP95": 53.31
  }
}
```

（示例取自 `scripts/bench/baseline.local-r18.json`；数值随机器、commit 与并发负载变化。）

`label` 与 `workerMode` 是 schema 之外的两个登记字段，只为 A/B 时可追溯。

### 指标定义

| 字段 | 测量方式 | 判定 |
| --- | --- | --- |
| `backendHealthMs.p50/p95` | `samples` 次冷启动：每次全新临时数据目录 + `bun run bun-backend/src/server.ts`，量「`spawn` → `/api/health` 首次 200」的墙钟毫秒，取 p50 / p95 | 无绝对阈值，A/B 容忍 10% |
| `paneSwitchP95Ms` | Electron 窗口内工作台已加载 4 个面板（演示 / 任务与决策 / 材料 / 推理）后，点击 chip → 活动 chip 与目标面板都可见的耗时，24 次取 P95 | **≤ 150ms** |
| `remotePatchApplyP95Ms` | 页面内另起一条 WS，向 `/ws/chat/<sid>` 连发 `deck_project_patch`（revision 逐条 +1），量「发送 → 面板 `data-deck-revision` 变成目标值」的耗时，`max(5, samples)` 次取 P95 | **≤ 300ms** |
| `streamLongTasksOver50Ms` | 一次真实流式回合（stub 输出 200 个 delta，间隔 8ms）期间，页面内 `PerformanceObserver({type:"longtask"})` 统计到的长任务条数 | 计数指标，基准 × (1 + 容忍) + 1 |
| `streamFrameGapP95Ms` | 同一流式回合期间，页面内 `requestAnimationFrame` 相邻帧间隔的 P95；采样不足 10 帧直接判为基础设施失败 | 无绝对阈值，A/B 容忍 10% |
| `idleRssMbPerActiveSession` | 后端进程**整棵进程树**的常驻内存差：`(创建并激活 10 个会话后的树 RSS − 0 会话时的树 RSS) / 10`，单位 MB。树包含后端自身与它派生的子进程（`worker-mode=process` 时含各 worker） | 无绝对阈值，A/B 容忍 10% |
| `promptRpcAckMsP95` | 直连 `/ws/chat/<sid>`（跳过 UI）发 `chat` 帧 → 收到该回合首个 `token` 事件的毫秒数，先跑一个预热回合不计入，再取 `samples` 次 P95。模型为本地 stub，因此在 `inprocess` 与 `process` 两种拓扑之间可直接比较 IPC 开销 | 无绝对阈值，A/B 容忍 10% |

流式回合通过真实输入框与发送按钮发起（`_electron-driver.cjs` 的 `send_prompt`），
不注入任何测试后门；`streamFrameGapP95Ms` 只在「运行中 → 回到空闲」的窗口内累计帧间隔。

### 退出码

- `0`：全部指标采到且未越过绝对阈值。
- `1`：`paneSwitchP95Ms > 150`、`remotePatchApplyP95Ms > 300`，或任一指标取不到有效数值 /
  基础设施失败（后端未就绪、Electron 缺失、渲染帧不足等）。不会用占位数字充数。

### 参考耗时

`samples=5` 在 Ryzen 7 5800H 上约 50–80 秒（冷启动 5 次约 18s、后端与 Electron 启动约
15s、prompt 往返 6 回合约 5s）。

## 2. compare-bench.mjs

```
node scripts/bench/compare-bench.mjs <baseline.json> <current.json>
     [--markdown <path>] [--json <path>] [--tolerance <pct>]
```

全部指标方向一致（越低越好），判定规则：

1. 延迟 / 内存类：`current > baseline × (1 + tolerance%)` 记为退化，`tolerance` 默认 10。
2. 计数类 `streamLongTasksOver50Ms`：`current > baseline × (1 + tolerance%) + 1` 记为退化。
   加 1 的 ε 是为了小计数噪声：`0→1` 通过、`0→2` 记为退化。
3. 绝对阈值：`paneSwitchP95Ms ≤ 150`、`remotePatchApplyP95Ms ≤ 300`，当前值越线即失败，
   与基线多少无关。

输出 Markdown 表格（stdout，`--markdown` 另存）与 JSON 摘要（stdout 末行
`BENCH_COMPARE_RESULT`，`--json` 另存完整行明细）。退出码：`0` 通过、`1` 存在退化、
`2` 输入非法（文件缺失、非 JSON、`schemaVersion !== 1`、指标缺失或非有限数值）。

判定是纯相对阈值，因此量级很小的指标（`paneSwitchP95Ms` 十几毫秒、`streamFrameGapP95Ms`
几毫秒）在机器有并发负载时单轮之间就会出现十几毫秒的抖动，进而被判为退化。做 A/B 结论时
基线取连续 3 轮的中位数（同 `benchmark` 常规做法），确有环境差异时用 `--tolerance` 显式
放宽容忍度并记录理由，不要改动指标口径。

## 3. mutation-check.mjs

```
node scripts/bench/mutation-check.mjs [--write-baseline] [--out <file>] [--module <key>]
```

覆盖模块与定向单测（均为纯逻辑，单测在数百毫秒到两秒内跑完）：

| 模块 | 单测 | 变异上限 |
| --- | --- | --- |
| `bun-sidecar/src/plugins/plugin-loader.ts` | `bun-sidecar/tests/plugin-registry.test.ts` | 24 |
| `web/src/hooks/chatTurns.ts` | `web/tests/chatTurns.test.ts` | 30 |
| `web/src/lib/runbook.ts` | `web/tests/runbook.test.ts` | 30 |

变异算子（每个变异体只改一处，按行内首个命中点）：`<=`↔`>=`、`===`↔`!==`、
`==`↔`!=`、`&&`↔`||`、两侧带空白的 `<`↔`>`（泛型实参 `Array<Foo>` 这类写法不翻，避免造出
语法坏掉的变异体）、`true`↔`false`。候选点超过上限时在整文件范围内均匀取样。万一变异体语法
坏了，先用 `bun build --target=bun --no-bundle` 判出并排除出分母（记在 stdout 的
「语法无效已排除」计数里）。

隔离方式：源文件永不改动。每个变异体写成原模块同目录的
`.<base>.mutant-<pid>-<idx>.ts`（同目录才能让它的相对 import 原样解析），配合 OS 临时目录
里的 `--preload` 文件注册 `mock.module(原模块绝对路径, () => import(变异副本))`，然后原样
运行既有单测；跑完立刻删除副本。预载文件与变异副本都不匹配 `*.test.ts`，因此别人并发跑
`bun test` 不会误收。单测子进程 30s 超时，超时按「已杀死」计。

产出 `{ schemaVersion: 1, modules: { <模块>: { mutants, killed, survived, scorePct } } }`
到 `artifacts/bench/mutation-report.json`（可用 `--out` 改）。`--write-baseline` 把各模块
`scorePct` 写进 `scripts/bench/mutation-baseline.json` 作为下限，且只升不降（本次低于已
记录下限时保留旧下限并给出警告）；之后普通运行任一模块低于下限退出码 1。

当前基线（`scripts/bench/mutation-baseline.json`）：`plugin-loader.ts` 45.8%（11/24）、
`chatTurns.ts` 70%（21/30）、`runbook.ts` 56.7%（17/30），全量一次约 75 秒。

## 4. 文件清单

| 文件 | 作用 |
| --- | --- |
| `run-bench.mjs` | 基准采集入口 |
| `compare-bench.mjs` | A/B 对比与判定 |
| `mutation-check.mjs` | 变异测试与基线棘轮 |
| `_bench-harness.mjs` | 基准基础设施：隔离数据目录与后端子进程、模型 stub、进程树 RSS、驱动控制通道 |
| `_electron-driver.cjs` | Electron 主进程驱动：页面内 Pane 切换 / patch 应用 / 流式帧采样 |
| `_electron-preload.cjs` | 加载真实桌面 preload |
| `baseline.local-r18.json` | 本机基线样本（本地测得的 `BenchReport`） |
| `mutation-baseline.json` | 变异检出率下限 |
