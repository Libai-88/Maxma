/**
 * genui/library.tsx — 生成式 UI 的组件白名单（OpenUI Lang）。
 *
 * ## 为什么是白名单
 *
 * 模型只能从本文件注册的组件里挑，props 只能落在 Zod schema 之内。
 * 不存在「模型写任意 HTML/React 再执行」那条路——这是与自由式生成式 UI
 * 的根本安全差异，也是它能进本仓（`docs/security-contract.md`）的前提。
 *
 * ## 动作（actions）的边界
 *
 * 模型能「点」到的每个动作都在本文件里用 `defineAction` 声明过，参数有
 * Zod schema。运行时 `onAction` 只做**白名单内的事**：复制文本、弹提示、
 * 把选择回填给对话。没有 `eval`、没有任意 URL 跳转（`@OpenUrl` 由宿主
 * 自行决定是否放行）、没有任意网络请求。
 *
 * 内置动作里 `@Set`/`@Reset`/`@Run` 由 OpenUI 运行时自己执行；`@ToAssistant`、
 * `@OpenUrl` 和自定义动作以事件形式交给宿主。
 */
import {
  action,
  createLibrary,
  defineAction,
  defineComponent,
  useTriggerAction,
  type ActionPlan,
} from '@openuidev/react-lang'
import { z } from 'zod/v4'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { genUiToolPromptSpecs } from '@/genui/dataSources'
import { ChartView } from '@/genui/ChartView'

// ─────────────────────────── 自定义动作 ───────────────────────────

/** 复制文本。宿主持有 `safeCopyText`，能兜住 WebView2 的权限拒绝。 */
export const copyText = defineAction({
  name: 'CopyText',
  description: '把给定文本复制到剪贴板。',
  params: z.object({
    text: z.string().describe('要复制的文本'),
    label: z.string().optional().describe('提示语，例如「已复制路径」'),
  }),
})

/** 把用户的选择回填给对话，触发下一轮。 */
export const sendToChat = defineAction({
  name: 'SendToChat',
  description: '把一段话作为用户消息发送给助手，继续对话。',
  params: z.object({
    message: z.string().describe('要发送给助手的消息'),
  }),
})

/** 轻提示。用于「已执行」这类无需打断的反馈。 */
export const notify = defineAction({
  name: 'Notify',
  description: '显示一条轻提示，不打断用户。',
  params: z.object({
    message: z.string().describe('提示内容'),
    tone: z.enum(['info', 'success', 'error']).optional().describe('提示类型'),
  }),
})

// ─────────────────────────── 组件 ───────────────────────────

/** 指标卡：单个数字 + 标签。最小的「结构化输出」验证单元。 */
const Metric = defineComponent({
  name: 'Metric',
  description: '一个带标签的数值指标，用于展示统计结果。',
  props: z.object({
    label: z.string().describe('指标名称，例如「本周提交」'),
    value: z.string().describe('指标值（已格式化的字符串，例如 "128" 或 "3.4s"）'),
    hint: z.string().optional().describe('补充说明，例如同比变化'),
  }),
  component: ({ props }) => (
    <div className="border-y border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-3 py-2">
      <div className="nd-eyebrow">{props.label}</div>
      <div className="mt-0.5 font-mono text-title text-foreground">{props.value}</div>
      {props.hint ? <div className="mt-0.5 text-meta text-muted-foreground">{props.hint}</div> : null}
    </div>
  ),
})

/** 表格：验证嵌套数组 props 的流式解析。 */
const Table = defineComponent({
  name: 'Table',
  description: '简单数据表格，用于展示多行结构化记录。',
  props: z.object({
    headers: z.array(z.string()).describe('列标题'),
    rows: z.array(z.array(z.string())).describe('数据行，每行长度与 headers 一致'),
    caption: z.string().optional().describe('表格说明'),
  }),
  component: ({ props }) => (
    <div className="overflow-x-auto border-y border-[var(--nd-rule)]">
      <table className="w-full border-collapse text-ui">
        {props.caption ? (
          <caption className="nd-eyebrow px-2 py-1 text-left">{props.caption}</caption>
        ) : null}
        <thead>
          <tr className="border-b border-[var(--nd-rule-strong)]">
            {props.headers.map((h, i) => (
              <th key={i} className="px-2 py-1 text-left font-mono text-micro text-muted-foreground">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row, ri) => (
            <tr key={ri} className="border-b border-[var(--nd-rule)] last:border-0">
              {row.map((cell, ci) => (
                <td key={ci} className="px-2 py-1 text-foreground">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ),
})

/** 列表：验证简单数组 props。 */
const List = defineComponent({
  name: 'List',
  description: '要点列表，用于展示若干条目。',
  props: z.object({
    items: z.array(z.string()).describe('条目文本'),
    ordered: z.boolean().optional().describe('是否有序号'),
  }),
  component: ({ props }) => {
    const Tag = props.ordered ? 'ol' : 'ul'
    return (
      <Tag className={cn('nd-prose ml-4 space-y-0.5 text-body', props.ordered ? 'list-decimal' : 'list-disc')}>
        {props.items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </Tag>
    )
  },
})

/**
 * 按钮的渲染体。
 *
 * 为什么单独抽成具名组件：`useTriggerAction()` 是 Hook，直接在
 * `defineComponent({ component: ({ props }) => ... })` 的匿名函数里调用
 * 会被 `react-hooks/rules-of-hooks` 判违规（函数名不是大写开头）。
 * 抽出来既过 lint，也让 Hook 的调用点显式可见。
 */
function ActionButtonView({
  label,
  actionPlan,
  variant,
}: {
  label: string
  actionPlan?: ActionPlan | { type?: string; params?: Record<string, unknown> }
  variant?: 'primary' | 'outline'
}) {
  const triggerAction = useTriggerAction()
  return (
    <Button
      type="button"
      size="sm"
      variant={variant === 'outline' ? 'outline' : 'default'}
      onClick={() => triggerAction(label, undefined, actionPlan)}
    >
      {label}
    </Button>
  )
}

/** 选择组的渲染体。同上，Hook 必须在具名组件里。 */
function ChoiceGroupView({ prompt, options }: { prompt: string; options: string[] }) {
  const triggerAction = useTriggerAction()
  return (
    <div className="border-y border-[var(--nd-rule)] px-3 py-2">
      <p className="text-ui text-foreground">{prompt}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {options.map((option, i) => (
          <Button
            key={i}
            type="button"
            size="xs"
            variant="outline"
            onClick={() => triggerAction(option)}
          >
            {option}
          </Button>
        ))}
      </div>
    </div>
  )
}

/**
 * 动作按钮：交互动作的入口。
 *
 * `action()` 是 OpenUI 的动作槽——模型在这里写 `@CopyText("...")` 或
 * `Action([...])`。`useTriggerAction()` 负责按顺序执行动作，并把宿主
 * 该处理的事件交给 `onAction`。空动作时它发一条 `continue_conversation`，
 * 即「点了就当用户说了这句话」，这是官方定义的降级语义。
 */
const ActionButton = defineComponent({
  name: 'ActionButton',
  description: '一个可点击的按钮，点击后执行指定动作。',
  props: z.object({
    label: z.string().describe('按钮文字'),
    action: action().optional().describe('点击后执行的动作'),
    variant: z.enum(['primary', 'outline']).optional().describe('视觉样式'),
  }),
  component: ({ props }) => (
    <ActionButtonView label={props.label} actionPlan={props.action} variant={props.variant} />
  ),
})

/**
 * 选择组：把「让用户挑一个」做成结构化交互。
 *
 * ## 为什么选项是纯字符串，而不是 `{label, action}` 对象
 *
 * 实测（2026-12-09）：对象形状 + 动作槽对模型太难猜。模型会把选项写成
 * `{"先做界面原型": @SendToChat("...")}` 这种单键映射，schema 校验失败后
 * 整个选项列表被静默丢弃——界面上只剩一句提问，用户无从点起。
 *
 * 改成扁平签名后，点选语义是统一的：把选项文字作为用户消息发回对话
 * （`triggerAction` 在动作槽为空时的官方降级行为就是发
 * `continue_conversation`）。模型只需要列字符串，不需要理解嵌套动作。
 */
const ChoiceGroup = defineComponent({
  name: 'ChoiceGroup',
  description: '一组可选项。用户点选某一项后，该项文字会作为消息发回对话。',
  props: z.object({
    prompt: z.string().describe('提问或说明文字'),
    options: z.array(z.string()).describe('选项文字列表，建议 2-4 项'),
  }),
  component: ({ props }) => <ChoiceGroupView prompt={props.prompt} options={props.options} />,
})

/**
 * 图表：柱状 / 折线的同一入口。
 *
 * 数据用「两列并存」（labels + values）而不是 `[{label, value}]` 对象数组：
 * 实测对象数组对模型太啰嗦，写错一个括号整图消失；两列并存和 `Table` 的
 * 写法一致，模型已经会了。
 *
 * 为什么不引图表库：本仓 2026-11-17 已移除 recharts（0 引用），而这里只需
 * 「值 → 高度百分比」与「值 → 折线路径」两段算术，见 chartGeometry.ts。
 */
const Chart = defineComponent({
  name: 'Chart',
  description: '柱状图或折线图，用于展示一组数值的对比或趋势。',
  props: z.object({
    labels: z.array(z.string()).describe('横轴标签，每个数据点一个'),
    values: z.array(z.union([z.number(), z.string()])).describe('数值，与 labels 一一对应；可写 "1,234" 或 "12%"'),
    kind: z.enum(['bar', 'line']).optional().describe('bar=对比，line=趋势；默认 bar'),
    title: z.string().optional().describe('图表标题'),
  }),
  component: ({ props }) => (
    <ChartView labels={props.labels} values={props.values} kind={props.kind} title={props.title} />
  ),
})

/**
 * 根容器：竖向堆叠。
 *
 * 容器不走 `children`，而是把一个内容槽声明成 props 里的数组，
 * 再用 `renderNode(...)` 交给运行时渲染子节点——这是 OpenUI 的嵌套约定
 * （见 docs/openui-lang/defining-components 的 `.ref` 一节）。
 * zod 的键序就是位置参数顺序，所以 `children` 放第一位。
 */
const Stack = defineComponent({
  name: 'Stack',
  description: '竖向容器，把多个块从上到下排列。',
  props: z.object({
    children: z
      .array(z.union([Metric.ref, Table.ref, Chart.ref, List.ref, ActionButton.ref, ChoiceGroup.ref]))
      .describe('子块'),
    gap: z.enum(['sm', 'md']).optional().describe('块间距'),
  }),
  component: ({ props, renderNode }) => (
    <div className={cn('flex flex-col', props.gap === 'sm' ? 'gap-1' : 'gap-3')}>
      {renderNode(props.children)}
    </div>
  ),
})

export const genUiLibrary = createLibrary({
  components: [Stack, Metric, Table, Chart, List, ActionButton, ChoiceGroup],
  actions: [copyText, sendToChat, notify],
  root: 'Stack',
  componentGroups: [
    { name: '布局', components: ['Stack'] },
    {
      name: '展示',
      components: ['Metric', 'Table', 'Chart', 'List'],
      notes: [
        '- 数值的**对比**用 Chart(kind="bar")，**随时间的变化**用 Chart(kind="line")。',
        '- Chart 的取值是 `labels` 与 `values` 两个数组，长度一一对应；不要写对象数组。',
        '- 只有一个数值时用 Metric，不要画一张只有一根柱子的图。',
      ],
    },
    {
      name: '交互',
      components: ['ActionButton', 'ChoiceGroup'],
      notes: [
        '- 按钮的 action 只能写本库已声明的动作：@CopyText / @SendToChat / @Notify，以及内置的 @ToAssistant / @OpenUrl。',
        '- 需要用户挑一个时用 ChoiceGroup，不要用一段文字问「你要哪个」。',
        '- ChoiceGroup 的 options 是纯字符串数组，不要写成对象或键值对。',
      ],
    },
  ],
})

/**
 * 给模型的系统提示词。`library.prompt()` 会把组件签名与 OpenUI Lang 语法
 * 一起吐出来，不需要手抄 schema 说明——组件改了提示词自动跟着变。
 */
export const genUiSystemPrompt = genUiLibrary.prompt({
  preamble:
    '你可以用 OpenUI Lang 直接生成界面，而不只是文字。当用户要看数据、对比、清单或指标时，优先生成界面；需要用户做选择或触发操作时，用交互组件。需要实时数据时用 Query——它由运行时代为调用，不会回到你这里。',
  // 工具清单进提示词，模型才知道 `Query("name", ...)` 里能填什么、返回什么形状。
  // `Query` 的参数是「工具名 + 参数对象 + 默认值」，默认值必须是完整的空形状，
  // 否则数据回来之前组件渲染会崩。
  tools: genUiToolPromptSpecs(),
  toolExamples: [
    'root = Stack([m1, m2, t1])',
    'stats = Query("activity_stats", {}, {total: 0, by_category: {}, uptime_seconds: 0})',
    'm1 = Metric("活动总数", stats.total, "累计记录")',
    'm2 = Metric("运行时长", stats.uptime_seconds, "秒")',
    'recent = Query("activity_recent", {limit: 10}, {records: [], total: 0})',
    't1 = Table(["类别", "事件", "消息"], recent.records.category, "最近活动")',
    'root = Stack([p1])',
    'plist = Query("provider_list", {}, {providers: []})',
    'p1 = List(plist.providers.label, false)',
    'root = Stack([c1])',
    'c1 = Chart(["一月", "二月", "三月"], [42, 58, 51], "bar", "各月提交")',
  ],
  examples: [
    'root = Stack([m1, t1, b1])',
    'm1 = Metric("本周提交", "128", "+12%")',
    't1 = Table(["文件", "变更"], [["a.ts", "+12"], ["b.ts", "-3"]], "改动统计")',
    'b1 = ActionButton("复制改动摘要", @CopyText("3 个文件，+15 / -3"))',
    'root = Stack([c1])',
    'c1 = Chart(["周一", "周二", "周三"], [12, 18, 9], "line", "近三天请求量")',
    'root = Stack([c1])',
    'c1 = ChoiceGroup("接下来做什么？", ["先修构建", "先写文档"])',
  ],
})
