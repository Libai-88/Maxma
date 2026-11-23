# 负例闸门

在 `web/src/__ui_negative_probe.tsx` 临时注入三类违规，运行守卫，确认**非零退出**；删除临时文件后再跑，确认恢复 0。

临时探针包含：

- `text-[10px]`、`rounded-[16px]`、`shadow-lg`、无 `duration-*` 的 `transition`
- `bg-card` 嵌套、`rounded-full border` 的伪胶囊
- `border p-0` 的贴边容器
- `bg-purple-500`、`text-[#8B5CF6]`

| 守卫 | 注入后 | 清理后 | 日志 |
| --- | ---: | ---: | --- |
| `check-type-scale.mjs` | exit 1 | exit 0 | `negative-type-scale.log` / `negative-clean-rerun.log` |
| `check-hardcoded-colors.mjs` | exit 1 | exit 0 | `negative-colors.log` / `negative-clean-rerun.log` |
| `check-spacing.mjs` | exit 1 | exit 0 | `negative-spacing.log` / `negative-clean-rerun.log` |

临时文件已删除，工作树不再包含探针。

边界：这三条是源码级守卫的 fail-closed 证明；页面级 `nestedCards=0` / `glass=0` 由最终 live audit 与截图矩阵验证，不通过注入生产页面来制造假页面负例。
