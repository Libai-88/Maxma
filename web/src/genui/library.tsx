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
import { ChevronRight } from 'lucide-react'
import { z } from 'zod/v4'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { focusRing } from '@/lib/ui'
import { genUiToolPromptSpecs } from '@/genui/dataSources'
import { ChartView } from '@/genui/ChartView'
import { resolveChartConfig } from '@/genui/chartGeometry'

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

/**
 * 请求执行一次写入 —— 本库**唯一**的写入口。
 *
 * ## 为什么参数只有一个字符串
 *
 * 真机（2026-12-09）两轮都失败在参数形状上：模型把它写成
 * `@RequestWrite(summary: "...", message: "...")`，而 OpenUI Lang 的动作槽
 * **只认位置参数** —— 那些 `名字:` 会被当成额外实参塞进来（运行时报
 * `excess-args: takes 3 arg(s), got 6`，`summary` 收到字面量 "summary"，
 * `danger` 收到 ":"）。组件调用支持 `名字=值`，动作槽不支持；这是语言侧的
 * 不对称，不是模型写错，靠提示词纠正只是在赌它记住。
 *
 * 所以把参数压到**一个**位置字符串：确认框里显示的就是发出的那句话，
 * 确认内容与执行内容天然一致。少一个参数就少一类错位。
 *
 * ## 为什么没有通用的 `Call(url, body)`
 *
 * 泛化入口等于把「模型能改任意状态」做成 API。真正的写入由 agent 走它
 * 自己的 PathPolicy / 命令守卫 / 审计快照 / 审批门执行。
 */
export const requestWrite = defineAction({
  name: 'RequestWrite',
  description: '请求执行一次写入（改文件、跑命令、删东西）。用户确认后，这句指令会作为用户消息发给助手执行。',
  params: z.object({
    instruction: z
      .string()
      .describe('要做什么：具体到文件与值，例如「把 build/out.txt 的内容改成 done」。它同时是确认文案与执行指令'),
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
    // 2.8.28：从「两条横线的裸行」改成一张 KPI 小卡：纸面底 + 发丝边 + 圆角，
    // 标签在上、等宽大数字居中主导、补充说明垫底，和图表卡同一套语言。
    <div className="animate-in fade-in-0 slide-in-from-bottom-1 flex flex-col gap-1.5 rounded-md border border-[var(--nd-rule)] bg-[var(--nd-paper)] px-4 py-3 duration-300 ease-out">
      <div className="text-caption font-medium tracking-wide text-muted-foreground">{props.label}</div>
      <div className="font-mono text-display font-semibold leading-none tracking-tight tabular-nums text-foreground">
        {props.value}
      </div>
      {props.hint ? <div className="text-caption leading-snug text-muted-foreground">{props.hint}</div> : null}
    </div>
  ),
})

/**
 * 小节标题。
 *
 * 真机踩到（2026-12-09）：模型给一组块起名时会写 `Title("...")`，库里没有
 * 这个组件 → 整段 UI 判为 unknown-component 后渲染失败。它只是个标题，
 * 成本极低，收下比反复纠正模型划算。
 */
const Title = defineComponent({
  name: 'Title',
  description: '小节标题，用于给下面的一组内容起名。',
  props: z.object({
    text: z.string().describe('标题文字'),
  }),
  component: ({ props }) => (
    // 早先是「带底边线 + px-3 py-1.5」的横条，在真机上被压成一条细缝：
    // 上下各 6px 内边距 + 一条竖线，视觉重量全被旁边的按钮吃掉。
    // 2.8.28：左侧加一枚 3px 的主色书签条，标题升到 subtitle 字重 600——
    // 不需要外框，分组关系一眼可见。
    <div className="flex items-center gap-2.5 pt-1">
      <span aria-hidden className="h-3.5 w-[3px] shrink-0 rounded-full bg-[var(--brand)]" />
      <p className="text-subtitle font-semibold leading-snug tracking-tight text-foreground">{props.text}</p>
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
    // 2.8.28：表格收进圆角纸面卡；表头用 sunken 底 + caption 字重，行间用发丝线，
    // 悬停整行淡亮，数字列右对齐更利落——不再是两条横线夹一张裸表。
    <div className="animate-in fade-in-0 slide-in-from-bottom-1 overflow-hidden rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper)] duration-300 ease-out">
      {props.caption ? (
        <div className="border-b border-[var(--nd-rule)] px-4 py-2.5 text-caption font-medium text-muted-foreground">
          {props.caption}
        </div>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-ui">
          <thead className="bg-[var(--nd-paper-sunken)]">
            <tr>
              {props.headers.map((h, i) => (
                <th key={i} className="whitespace-nowrap px-4 py-2 text-left text-caption font-medium text-muted-foreground">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {props.rows.map((row, ri) => (
              <tr
                key={ri}
                className="border-t border-[var(--nd-rule)] transition-colors duration-fast ease-standard last:border-b-0 hover:bg-[var(--hover-faint)]"
              >
                {row.map((cell, ci) => (
                  <td
                    key={ci}
                    className={cn(
                      'px-4 py-2.5 align-top text-foreground',
                      /^[-+¥$€£]?[\d.,%\s]+$/.test(cell.trim()) && 'tabular-nums',
                    )}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
    // 2.8.28：告别 markdown 默认圆点。无序用主色小圆点，有序用等宽数字徽章，
    // 条目之间留出呼吸，读起来像一份排版过的清单。
    if (props.ordered) {
      return (
        <ol className="flex flex-col gap-2 py-0.5">
          {props.items.map((item, i) => (
            <li key={i} className="flex items-start gap-3 text-body leading-relaxed text-foreground">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-[var(--nd-rule)] bg-[var(--nd-paper)] font-mono text-micro tabular-nums text-muted-foreground">
                {i + 1}
              </span>
              <span className="min-w-0">{item}</span>
            </li>
          ))}
        </ol>
      )
    }
    return (
      <ul className="flex flex-col gap-2 py-0.5">
        {props.items.map((item, i) => (
          <li key={i} className="flex items-start gap-3 text-body leading-relaxed text-foreground">
            <span aria-hidden className="mt-[0.62em] size-1.5 shrink-0 rounded-full bg-[var(--brand)]" />
            <span className="min-w-0">{item}</span>
          </li>
        ))}
      </ul>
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
    // `Stack` 是 flex-col，块会被拉满宽度——按钮拉成整宽横幅就不像按钮了。
    // 用自适应的行容器让按钮只占自身宽度，多个按钮横向排开、换行。
    <div className="flex flex-wrap gap-2 py-0.5">
      <Button
        type="button"
        size="sm"
        variant={variant === 'outline' ? 'outline' : 'default'}
        onClick={() => triggerAction(label, undefined, actionPlan)}
      >
        {label}
      </Button>
    </div>
  )
}

/** 选择组的渲染体。同上，Hook 必须在具名组件里。 */
function ChoiceGroupView({ prompt, options }: { prompt: string; options: string[] }) {
  const triggerAction = useTriggerAction()
  // 2.8.28：选项从一排小胶囊改成纵向选项卡——整行可点、左侧序号、右侧箭头，
  // 悬停时箭头轻推 2px，像一份真正等用户挑选的菜单，而不是挤在一起的标签。
  return (
    <div className="animate-in fade-in-0 slide-in-from-bottom-1 flex flex-col gap-3 rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-4 duration-300 ease-out">
      <p className="text-ui font-medium leading-snug text-foreground">{prompt}</p>
      <div className="flex flex-col gap-2">
        {options.map((option, i) => (
          <button
            key={i}
            type="button"
            onClick={() => triggerAction(option)}
            className={cn(
              'group flex w-full items-center justify-between gap-3 rounded-md border border-[var(--nd-rule)] bg-[var(--nd-paper-raised)] px-3.5 py-2.5 text-left text-ui text-foreground transition-colors duration-fast ease-standard hover:border-[var(--nd-rule-strong)] hover:bg-[var(--hover-faint)] active:translate-y-px',
              focusRing,
            )}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-[var(--nd-rule-strong)] font-mono text-micro tabular-nums text-muted-foreground">
                {i + 1}
              </span>
              <span className="truncate">{option}</span>
            </span>
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground transition-transform duration-fast ease-standard group-hover:translate-x-0.5"
            />
          </button>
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
/**
 * 按钮 props schema **工厂**。
 *
 * 与图表同一个教训（真机 2026-12-09）：两个组件共用同一个 z.object 实例时，
 * 运行时的 catalog 按对象身份建映射，后注册的把先注册的顶掉 —— 报错里
 * available 列表少一个，而源码看起来完全正常。所以每次 defineComponent 都
 * 调一次工厂，拿一个全新对象。
 */
function actionButtonProps() {
  return z.object({
    label: z.string().describe('按钮文字'),
    action: action().optional().describe('点击后执行的动作'),
    variant: z.enum(['primary', 'outline']).optional().describe('视觉样式'),
  })
}

const ActionButton = defineComponent({
  name: 'ActionButton',
  description: '一个可点击的按钮，点击后执行指定动作。',
  props: actionButtonProps(),
  component: ({ props }) => (
    <ActionButtonView label={props.label} actionPlan={props.action} variant={props.variant} />
  ),
})

/**
 * `Button` 是 `ActionButton` 的同义名。
 *
 * 真机踩到（2026-12-09）：让模型做写入按钮时它写了 `Button("...", @RequestWrite(...))`
 * —— 大多数 UI 语言里按钮就叫 Button。缺这个名字不是模型写错，是我们让人
 * 猜。两个名字都收，指向同一个渲染体。
 */
const ButtonNode = defineComponent({
  name: 'Button',
  description: '按钮，与 ActionButton 等价。点击后执行指定动作。',
  props: actionButtonProps(),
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
 * 图表：柱状图与折线图，各一个组件。
 *
 * ## 为什么不是 `Chart(labels, values)`
 *
 * 第一版就是这么设计的，真机验证（2026-12-09）直接失败：模型写的是
 * `BarChart({title, data: [{week, value}], xKey: "week", series: [...]})`
 * —— recharts 的形状。提示词打不过先验：模型见过的图表 API 比我们写在
 * prompt 里的那两行长得多。硬让模型改写法，等于每次生成都在赌它听话。
 *
 * 所以顺序反过来：组件名与参数形状都贴合模型本来就会写的那种，
 * `config` 作为一个整体对象接收（OpenUI Lang 的位置参数按 zod 键序绑定，
 * 声明一个 `config` 键，整个对象字面量就落到这个参数上）。
 *
 * ## 只取第一个系列
 *
 * `series` 是数组是因为模型会这么写，不是因为我们支持多系列。分组柱 /
 * 多折线是另一层能力，现在只画第一条，避免画出一堆重叠的柱子。
 */
const chartSeriesSchema = z.object({
  key: z.string().describe('数值取哪个字段'),
  label: z.string().optional().describe('系列名'),
})

/**
 * 图表 props schema **工厂**，不是共享实例。
 *
 * 真机踩到（2026-12-09）：BarChart 与 LineChart 传同一个 `chartPropsSchema`
 * 对象时，运行时的 catalog 只保留后注册的一个 —— 报错里 available 列表有
 * LineChart、没有 BarChart，而源码两处都写了。它按 schema 对象身份建映射，
 * 两个组件共用一个身份就等于互相顶掉。
 *
 * 所以每次 defineComponent 都调一次工厂，拿一个全新的 z.object。
 *
 * ## 为什么同时有 `config` 与扁平字段
 *
 * 真机连续两次跑出不同形状（2026-12-09）：
 *   1. `BarChart({"title": ..., "data": [...]})` —— 整体一个对象字面量
 *   2. `BarChart(title="...", data=[...], xKey="week", yKey="value")` —— 具名参数
 *
 * OpenUI Lang 两种都认：对象字面量绑到第一个位置参数，具名参数按键名绑。
 * 所以 `config` 占第一键接对象字面量，扁平字段并存接具名参数，最后由
 * `resolveChartConfig` 归一——硬选一种就是在赌模型听话。
 */
function chartPropsSchema() {
  return z.object({
    config: z
      .object({
        title: z.string().optional(),
        data: z.array(z.record(z.string(), z.unknown())),
        xKey: z.string(),
        yKey: z.string().optional(),
        series: z.array(chartSeriesSchema).optional(),
      })
      .optional()
      .describe('图表配置（整体对象写法）'),
    title: z.string().optional().describe('图表标题（具名参数写法）'),
    data: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe('数据行，每行一个对象，例如 [{week: "第一周", value: 12}]'),
    xKey: z.string().optional().describe('横轴标签取数据行里的哪个字段'),
    yKey: z.string().optional().describe('数值列的字段名（简写）'),
    series: z.array(chartSeriesSchema).optional().describe('数值系列；只画第一个'),
  })
}

type ChartProps = z.infer<ReturnType<typeof chartPropsSchema>>

function ChartNode(props: ChartProps & { kind: 'bar' | 'line' }) {
  const config = resolveChartConfig(props)
  if (!config) return null
  return <ChartView config={config} kind={props.kind} />
}

const BarChart = defineComponent({
  name: 'BarChart',
  description: '柱状图，用于比较一组数值。数值之间的对比用它，不要用折线图。',
  props: chartPropsSchema(),
  component: ({ props }) => <ChartNode {...(props as ChartProps)} kind="bar" />,
})

const LineChart = defineComponent({
  name: 'LineChart',
  description: '折线图，用于展示数值随时间的变化趋势。看变化用它，不要用柱状图。',
  props: chartPropsSchema(),
  component: ({ props }) => <ChartNode {...(props as ChartProps)} kind="line" />,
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
      .array(z.union([
        Title.ref,
        Metric.ref,
        Table.ref,
        BarChart.ref,
        LineChart.ref,
        List.ref,
        ActionButton.ref,
        ButtonNode.ref,
        ChoiceGroup.ref,
      ]))
      .describe('子块'),
    gap: z.enum(['sm', 'md']).optional().describe('块间距'),
  }),
  component: ({ props, renderNode }) => (
    <div className={cn('flex flex-col', props.gap === 'sm' ? 'gap-2' : 'gap-3')}>
      {renderNode(props.children)}
    </div>
  ),
})

export const genUiLibrary = createLibrary({
  components: [Stack, Title, Metric, Table, BarChart, LineChart, List, ActionButton, ButtonNode, ChoiceGroup],
  actions: [copyText, sendToChat, notify, requestWrite],
  root: 'Stack',
  componentGroups: [
    { name: '布局', components: ['Stack'] },
    {
      name: '展示',
      components: ['Title', 'Metric', 'Table', 'BarChart', 'LineChart', 'List'],
      notes: [
        '- 数值之间的对比用 BarChart，随时间的变化用 LineChart。只有一个数值时用 Metric，不要画只有一根柱子的图。',
        '- 数据形状：`data` 是**对象数组**，`xKey` 指横轴标签字段，`yKey` 指数值字段（也可写 `series: [{key: "y字段"}]`）。',
        '- 注意 data 是**对象数组**；二维字符串数组是 Table 的形状，不是图表的。',
      ],
    },
    {
      name: '交互',
      components: ['ActionButton', 'Button', 'ChoiceGroup'],
      notes: [
        '- 按钮用 ActionButton 或 Button（两者等价），action 只能写本库已声明的动作：@CopyText / @SendToChat / @Notify / @RequestWrite，以及内置的 @ToAssistant / @OpenUrl。',
        '- **动作参数只能写位置参数**：@RequestWrite("把 a.ts 的 1 改成 2")。写成 @RequestWrite(instruction: "...") 会被解析成多个实参而失败（只有组件参数支持 `名字=值`）。',
        '- **要改文件、跑命令、删东西时必须用 @RequestWrite，不要用 @SendToChat。** 前者会让用户先看到确认框，后者等于把写入伪装成聊天。',
        '- @RequestWrite 的那句话要写清「改哪个文件/执行什么命令、改成什么」，它原样进确认框，也原样作为指令发出。',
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
    'c1 = BarChart({title: "各月提交", data: [{month: "一月", count: 42}, {month: "二月", count: 58}], xKey: "month", series: [{key: "count"}]})',
  ],
  examples: [
    'root = Stack([m1, t1, b1])',
    'm1 = Metric("本周提交", "128", "+12%")',
    't1 = Table(["文件", "变更"], [["a.ts", "+12"], ["b.ts", "-3"]], "改动统计")',
    'b1 = ActionButton("复制改动摘要", @CopyText("3 个文件，+15 / -3"))',
    'root = Stack([b1])',
    'b1 = ActionButton("清理临时文件", @RequestWrite("把 build 目录里所有 .tmp 结尾的文件删掉，删完列出目录剩余文件确认"))',
    'root = Stack([c1])',
    'c1 = LineChart({title: "近三天请求量", data: [{day: "周一", n: 12}, {day: "周二", n: 18}], xKey: "day", series: [{key: "n"}]})',
    'root = Stack([c1])',
    'c1 = ChoiceGroup("接下来做什么？", ["先修构建", "先写文档"])',
  ],
})
