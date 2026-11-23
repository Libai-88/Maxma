# 性能前后对比

## 方法

- 同一台 Windows 机器、同一 Edge 150、同一 1440×900 视口、同一后端 `127.0.0.1:8000`。
- 两端都用**生产构建** + `vite preview`：旧 UI 5175，新 UI 5176；不是 dev server 对比。
- 页面 `/cowork`，`flexoki-dark`，等真实任务数据渲染（h1 + nav 出现）。
- cold：每次清浏览器缓存；warm：保留缓存。各跑 3 次取中位数。
- 路由切换：从 `/` 点击侧栏「任务」，在页面内用 `performance.now()` 计时到 `/cowork` h1 出现，跑 3 次取中位数。
- `backdrop-filter` 与字体资源取自同一页面（warm cache）的计算样式/`performance` 资源列表。

脚本：`D:\Temp\maxma-perf.mjs`；原始数据：`performance.json`。

## 结果

| 指标 | 旧 UI | 新 UI | 变化 |
| --- | ---: | ---: | ---: |
| cold 首屏（h1+nav，中位） | 570 ms | 523 ms | **-8.2%** |
| warm 首屏（中位） | 458 ms | 452 ms | **-1.3%** |
| DCL（cold 中位） | 95 ms | 91 ms | -4.2% |
| load（cold 中位） | 97 ms | 93 ms | -4.1% |
| FCP（cold 中位） | 72 ms | 64 ms | -11.1% |
| 路由切换（中位） | 38 ms | 35 ms | **-7.9%** |
| 页面级 `backdrop-filter` | 9 | **0** | -100% |

所有计时都在 10% 回归线内，cold/warm/路由切换均为负向（更快）；FCP 变快 11.1%，不是回归。

## 字体载荷

| 项 | 旧 UI | 新 UI |
| --- | ---: | ---: |
| Geist latin variable | 29,400 B | 29,400 B |
| Geist Mono latin variable | 23,128 B | 23,128 B |
| Newsreader latin variable | 0 | 58,084 B |
| **合计 encoded** | **52,528 B** | **110,612 B** |

新增 58,084 B（+110.6%），全部是标题拉丁 variable 字体；**CJK 子集 0 B**，中文使用本机 Noto Serif SC / Noto Sans SC / Songti SC 回落。字体不是网络瓶颈：本地 production cold 首屏仍快 8.2%，因为移除了 9 个页面级 blur。

## 取舍与边界

- 没有为了“性能数字”删掉 Newsreader；它承担标题的作者意图。若未来要压载荷，优先把标题字重收窄到 400–600，而不是再加第二组装饰字体。
- `transferSize` 在 warm 资源里为 0，因此报告用 `encodedBodySize` 比较真实字体文件大小。
- 只测本机 localhost；不代表公网首屏。冷启动 `/api/models/routing` 的 6.5s 是 Providers 数据探测，不是 UI 渲染回归，已在截图/Tell 审计中固定等待 9s。
- 旧 UI 的 9 个页面级 blur 样本包含 Header/Section/Button；新 UI 在相同页面为 0，浮层 blur 不计入页面级。
