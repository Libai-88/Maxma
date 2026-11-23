# 字体比较与载荷

## 选择

| 用途 | 字体 | 授权 | 理由 |
| --- | --- | --- | --- |
| 拉丁标题/引文 | Newsreader Variable | SIL OFL 1.1 | 有编辑感的衬线，和 Geist 的工程感形成“纸/墨”对照；仅加载 latin wght normal。 |
| 中文标题 | Noto Serif SC | SIL OFL 1.1 | 与 Newsreader 的衬线气质接近；使用本机字体，不下载 CJK 子集。 |
| 正文 | Geist Variable | SIL OFL 1.1 | 中性的现代无衬线，11–14px 下比 Inter 更紧、更少“默认 SaaS 感”。 |
| 中文正文 | Noto Sans SC | SIL OFL 1.1 | 本机字体，Windows/macOS 均有可接受回落。 |
| 数据/指纹 | Geist Mono Variable | SIL OFL 1.1 | 指纹、路径、时间需要等宽对齐；只加载 latin wght normal。 |

否决：Smiley Sans 中文标题识别度高，但 11px UI 与长正文不适合；Inter 本身不是 Tell，问题是“全站默认 Inter + 玻璃卡”的组合没有作者意图。

## 实测载荷（1440×900，`/cowork`，warm cache）

| 文件 | encoded bytes |
| --- | ---: |
| `geist-latin-wght-normal-*.woff2` | 29,400 |
| `geist-mono-latin-wght-normal-*.woff2` | 23,128 |
| `newsreader-latin-wght-normal-*.woff2` | 58,084 |
| **合计** | **110,612** |

旧 UI 只有 Geist + Geist Mono，合计 52,528 bytes。新增的 58,084 bytes 全部是 Newsreader 的 latin variable 字体；**CJK 子集为 0 字节**，中文走本机 Noto Serif SC / Noto Sans SC / Songti SC 回落。测试机 `document.fonts.check('16px "Noto Serif SC"')` 与 Noto Sans SC 均为 true。

## 性能取舍

新增字体载荷 +110.6%，但初渲染（cold）中位数从 570ms 降到 523ms（-8.2%），路由切换从 38ms 降到 35ms（-7.9%）；原因是页面级 9 个 `backdrop-filter` 全部移除。没有为了字体再引入第二组装饰字重。

复跑：`bun D:\Temp\maxma-perf.mjs`；详见 `audit/performance.json` 与 `audit/performance-report.md`。
