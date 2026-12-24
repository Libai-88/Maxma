# 演示理解基准（Deck Bench）

衡量演示工作台的两件事：**工具回执有多重**、**一轮任务要来回几次**。
用来验证「工具结果预算 + 只回改动页」是否真的把上下文压下来了。

## 文件

- `tasks.json`：三条固定任务（对外提案、内部周报、先读素材），含提示词、期望与要记的指标。
- `summarize-turn-metrics.mjs`：把 `logs/turn-metrics.jsonl` 汇总成表（每轮往返数、工具次数、结果字符、耗时、是否被工具调用上限掐断）。
- 离线体量测量在 `web/scripts/deck-result-size.ts`：不需要模型，直接拿真实文档规则算工具回执字符数。

## 度量从哪来

| 口径 | 来源 | 字段 |
| --- | --- | --- |
| 回合 | sidecar `kernel/turn-metrics.ts`，写 `<data>/logs/turn-metrics.jsonl` | `rounds`、`toolCalls`、`toolResultChars`、`toolImageChars`、`toolNames`、`toolMs`、`wallMs`、`outcome` |
| 单次工具 | `kernel/tools.ts` 的投影器回写 `resultProjection`（进模型结果里） | `truncated`、`notes` |
| 渲染端往返 | `web/.../deckAgentBridge.ts`，`window.__maxmaDeckPerf()` | `ms`、`argsChars`、`resultChars` |

度量默认开启；`MAXMA_TURN_METRICS=0` 关闭，`MAXMA_TURN_METRICS_FILE` 换路径。

## 用法

```powershell
# 离线体量（不需要模型）
cd web; bun scripts/deck-result-size.ts

# 跑完任务后汇总（默认读 logs/turn-metrics.jsonl，可用 MAXMA_DATA_DIR 指定数据目录）
bun benchmarks/deck/summarize-turn-metrics.mjs
bun benchmarks/deck/summarize-turn-metrics.mjs --json
```

## 当前基线（改造后）

离线测量（13 页演示、逐页 `add_slide`、每页一次 `deck_apply`）：

| | 改造前 | 改造后 |
| --- | --- | --- |
| 12 次 apply 回执合计 | 234,062 字符 | 50,652 字符 |
| 末次 apply 单次回执 | 29,537 字符 | 4,431 字符 |
| 压缩比 | — | 4.6x（越往后越高，末次 6.7x） |

两侧都含体检（`designReview`）；体检在验收判据落地后多了来源条目（约 1–1.5k 字符/次），
所以两栏都比判据之前略大、比值相应从 5.5x 变成 4.6x。

真机回合基线（三条任务，待录入）：见 `tasks.json` 的 `metrics` 字段。
