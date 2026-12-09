---
name: genui
description: 写 openui 围栏画界面必读。任何图表、指标卡、表格、按钮、点击动作、让用户挑选，都先读它拿组件与动作清单——不读会写出不存在的组件和自创动作，整块白屏。
---

# 生成式界面（OpenUI Lang）

聊天回复里可以直接内嵌一块界面，而不只是文字。围栏外照常是聊天内容。

**本页是围栏内容的唯一事实源。** 没读这一页就写围栏，等于凭记忆编组件名——会白屏。

```openui
root = Stack([m1, c1])
m1 = Metric("构建耗时", "12.4s", "-18%")
c1 = BarChart({title: "各模块体积", data: [{name: "web", mb: 5.1}, {name: "server", mb: 197}], xKey: "name", yKey: "mb"})
```

## 组件

| 组件 | 用途 |
| --- | --- |
| `Stack([...])` | 竖向容器，根节点 |
| `Title("...")` | 小节标题 |
| `Metric(label, value, hint?)` | 单个指标 |
| `Table(["列A","列B"], [[...], [...]], caption?)` | 二维表，`rows` 是**字符串**二维数组 |
| `BarChart(config)` / `LineChart(config)` | 对比用柱状，趋势用折线 |
| `List(["..."], ordered?)` | 要点列表 |
| `ActionButton("文字", @动作)` / `Button(同)` | 可点按钮 |
| `ChoiceGroup("问什么", ["选项1","选项2"])` | 让用户挑 |

图表 config：`{title, data: [{x字段: "标签", y字段: 12}], xKey: "x字段", yKey: "y字段"}`。
`data` 是**对象数组**；只有 `Table` 的行才是字符串二维数组。

## 动作

| 动作 | 效果 |
| --- | --- |
| `@CopyText("...")` | 复制到剪贴板 |
| `@SendToChat("...")` | 把这句话作为用户消息发回对话 |
| `@Notify("...")` | 轻提示 |
| `@RequestWrite("...")` | **改文件、跑命令、删东西只能用这个**。用户先看到确认框，确认后这句话作为指令发出 |

`@RequestWrite` 只接收**一个位置字符串**，它既是确认文案也是执行指令，要写清改哪个文件、改成什么：

```openui
root = Stack([b1])
b1 = ActionButton("清理临时文件", @RequestWrite("把 build 目录里所有 .tmp 结尾的文件删掉，删完列出剩余文件确认"))
```

**动作只认位置参数。** 写成 `@RequestWrite(instruction: "...")` 会被解析成多个实参而失败——只有组件参数支持 `名字=值`。

## 实时数据

`Query("工具名", 参数对象, 默认值)` 由运行时在浏览器里直连本机端点，**不回到模型**：

| 工具 | 返回 |
| --- | --- |
| `activity_stats` | `{total, by_category, started_at, uptime_seconds}` |
| `activity_recent` | `{records, total}` |
| `provider_list` | `{providers: [{id, label, enabled}]}` |
| `llm_usage` | 用量汇总 |

默认值必须是完整的空形状，否则数据回来之前组件渲染会崩。

```openui
root = Stack([m1])
stats = Query("activity_stats", {}, {total: 0, by_category: {}, uptime_seconds: 0})
m1 = Metric("活动总数", stats.total)
```

## 两个会让整块白屏的错

**1. 围栏里写 JSON。** 这里只认 OpenUI Lang 源码。`{"root":"card","elements":{"card":{...}}}` 那种形状会报
`parser/parse-failed`，整块不渲染。正确写法是 `root = Stack([m1])` 这样的逐行赋值。

**2. 动作不是本库声明的。** 比如 `{"type":"shell","command":"..."}` 这种自己发明的动作——本库只认
`@CopyText` / `@SendToChat` / `@Notify` / `@RequestWrite`。要改文件就用 `@RequestWrite("...")`。

## 什么时候别用

语法不确定就不要写围栏——围栏内解析失败整块不渲染，比纯文字更糟。一句话能说清的就别做界面。
