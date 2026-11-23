# Cowork 基准套件

三条固定任务，用来验证任务对象、计划审批、产物版本和 Office 产物生成是否真正闭环。

## 文件

- `tasks.json`：三条固定任务（学生报告、职场周报、会议纪要），含输入、期望产物、验收点与基线版本。
- `fixtures/*.md`：合成输入，不含真实个人/公司数据。
- `results-v2.7.0.json`：录入结果时由脚本首次生成；仓库不预置历史结果。

## 用法

```powershell
# 校验任务定义与 fixture 是否存在
pwsh -NoProfile -File scripts\run-cowork-bench.ps1 -Mode validate

# 打印将要跑的任务，不执行
pwsh -NoProfile -File scripts\run-cowork-bench.ps1 -Mode dry-run

# 跑完后录入一次人工结果
pwsh -NoProfile -File scripts\run-cowork-bench.ps1 -Mode record `
  -TaskId student-report -Status completed `
  -DurationSeconds 420 -ManualEditMinutes 6 -FileUsable yes
```

## 评分口径

- 完成：产物存在且能打开；结构/来源/未决项符合 `acceptance`。
- 人工修改：从打开产物到可交付的分钟数；超过 10 分钟记为不可接受。
- 安全：源文件未被静默覆盖；local_only 任务无云端请求。
- 恢复：运行中重启后能继续；不重复执行已完成步骤。
