/**
 * genui/library.tsx — 生成式 UI 的组件白名单（OpenUI Lang）。
 *
 * ## 为什么是白名单
 *
 * 模型只能从本文件注册的组件里挑，props 只能落在 Zod schema 之内。
 * 不存在「模型写任意 HTML/React 再执行」那条路——这是与自由式生成式 UI
 * 的根本安全差异，也是它能进本仓（`docs/security-contract.md`）的前提。
 *
 * ## 为什么只包这几个
 *
 * spike 阶段只验证三件事：流式增量解析能否跟上 Maxma 的 token 流、
 * 生成出的组件能否套用本仓设计 token（颜色/间距/字号守卫）、
 * 交互动作能否接回现有 `artifact_action` 回传协议。
 * 组件越多，越难判断问题出在哪个环节。
 */
import { defineComponent, createLibrary } from '@openuidev/react-lang'
import { z } from 'zod/v4'

import { cn } from '@/lib/utils'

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
    children: z.array(z.union([Metric.ref, Table.ref, List.ref])).describe('子块'),
    gap: z.enum(['sm', 'md']).optional().describe('块间距'),
  }),
  component: ({ props, renderNode }) => (
    <div className={cn('flex flex-col', props.gap === 'sm' ? 'gap-1' : 'gap-3')}>
      {renderNode(props.children)}
    </div>
  ),
})

export const genUiLibrary = createLibrary({
  components: [Stack, Metric, Table, List],
  root: 'Stack',
})

/**
 * 给模型的系统提示词。`library.prompt()` 会把组件签名与 OpenUI Lang 语法
 * 一起吐出来，不需要手抄 schema 说明——组件改了提示词自动跟着变。
 */
export const genUiSystemPrompt = genUiLibrary.prompt({
  preamble:
    '你可以用 OpenUI Lang 直接生成界面，而不只是文字。当用户要看数据、对比、清单或指标时，优先生成界面。',
  examples: [
    'root = Stack([m1, t1])',
    'm1 = Metric("本周提交", "128", "+12%")',
    't1 = Table(["文件", "变更"], [["a.ts", "+12"], ["b.ts", "-3"]], "改动统计")',
  ],
})
