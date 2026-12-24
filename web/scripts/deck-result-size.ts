/**
 * 演示工具结果的体量基线（离线、可重复，不需要模型）。
 *
 * 用真实的文档规则、真实的回执形状与真实的投影器，量出两件事：
 *   - 改造前：`deck_apply` 每次回执多少字符、12 次累计多少（缩进 2 的 JSON）
 *   - 改造后：同一份回执经 `projectToolResult`（脱敏 + 预算 + 紧凑输出）后多少
 *
 * 运行：`bun scripts/deck-result-size.ts`（在 web 目录内跑，别名按 web/tsconfig 解析）
 */
import { createDeckDoc } from '@/lib/deckLayouts'
import { applyDeckOperations, summarizeDeck } from '@/lib/deckOperations'
import { auditDeck } from '@/lib/deckAudit'
import { createRunbookState, runbookSummary } from '@/lib/runbook'
import { projectDeckSummary } from '../../bun-sidecar/src/tools/deck'
import { projectToolResult } from '../../bun-sidecar/src/tools/result-projection'

const PAGE_COUNT = 12

const TOPICS: Array<Array<Record<string, unknown>>> = [
  [{ op: 'add_slide', layout: 'cover', title: 'Q3 经营复盘', subtitle: '收入、渠道与交付' }],
  [{ op: 'add_slide', layout: 'agenda', title: '三块内容', bullets: ['收入结构', '渠道效率', '交付节奏'] }],
  [{ op: 'add_slide', layout: 'stats', title: '复购贡献增长 12%', stats: [{ value: '128%', label: '同比增速' }, { value: '12%', label: '复购贡献' }] }],
  [{ op: 'add_slide', layout: 'title-bullets', title: '新客成本持平', bullets: ['投放单价涨 6%', '转化率涨 6%', '净效果持平'] }],
  [{ op: 'add_slide', layout: 'chart', title: '渠道成本下降 4%', chart: { chartType: 'bar', labels: ['Q1', 'Q2', 'Q3'], series: [{ name: '成本', values: [12, 11, 10] }] } }],
  [{ op: 'add_slide', layout: 'table', title: '三条线毛利对照', table: { headerRow: true, rows: [['线', '毛利', '备注'], ['A', '38%', '稳'], ['B', '22%', '待提升']] } }],
  [{ op: 'add_slide', layout: 'two-column', title: '试点与推广的差别', bullets: ['试点看可行性', '推广看一致性'] }],
  [{ op: 'add_slide', layout: 'steps', title: '三步走', bullets: ['试点', '复盘', '推广'] }],
  [{ op: 'add_slide', layout: 'section', title: '下半场', subtitle: 'Q4 目标' }],
  [{ op: 'add_slide', layout: 'title-bullets', title: '交付节奏收紧', bullets: ['周维度对齐', '月维度复盘'] }],
  [{ op: 'add_slide', layout: 'quote', quote: '复购是收入的主要来源', attribution: '内部经营分析' }],
  [{ op: 'add_slide', layout: 'closing', title: 'Q4 目标与负责人' }],
]

let deck = createDeckDoc({ title: 'Q3 经营复盘' })
deck = { ...deck, runbook: createRunbookState('guided') }

const rows: Array<{ call: string; before: number; after: number; slides: number }> = []

for (let index = 0; index < Math.min(PAGE_COUNT, TOPICS.length); index += 1) {
  const operations = TOPICS[index]!
  // 每页一次 apply：与技能的「逐页」节奏一致。
  const applied = applyDeckOperations(deck, operations)
  if (!applied.changed) throw new Error(`第 ${index + 1} 页没有变化`)
  deck = applied.deck

  const selectedSlideId = applied.selectedSlideId ?? null
  const summary = summarizeDeck(deck, selectedSlideId)
  const designReview = auditDeck(deck)
  const runbook = runbookSummary(deck.runbook, deck.revision)

  // 改造前：handleDeckAgentCommand 剥掉 deck 后的回执，按旧的缩进写法序列化。
  const before = JSON.stringify({
    ok: true,
    changed: applied.changed,
    addedSlideIds: applied.addedSlideIds,
    addedElementIds: applied.addedElementIds,
    touchedSlideIds: applied.touchedSlideIds,
    selectedSlideId,
    messages: applied.messages,
    revision: deck.revision,
    summary,
    designReview,
    runbook,
  }, null, 2).length

  // 改造后：只展开本次改动页，其余页降成索引行；再经工具出口的投影器与紧凑序列化。
  const touched = new Set<string>([
    ...(applied.touchedSlideIds ?? []),
    ...(applied.addedSlideIds ?? []),
    ...(selectedSlideId ? [selectedSlideId] : []),
  ])
  const after = projectToolResult({
    content: [{
      type: 'text',
      text: JSON.stringify({
        ok: true,
        changed: applied.changed,
        addedSlideIds: applied.addedSlideIds,
        addedElementIds: applied.addedElementIds,
        touchedSlideIds: applied.touchedSlideIds,
        selectedSlideId,
        messages: applied.messages,
        revision: deck.revision,
        summary: projectDeckSummary(summary, { detail: 'outline', detailedSlideIds: touched }),
        designReview,
        runbook,
      }),
    }],
  }).content[0]!.text.length

  rows.push({ call: `apply#${index + 1}`, before, after, slides: deck.slides.length })
}

console.log('页数', deck.slides.length, '元素数', deck.slides.reduce((sum, slide) => sum + slide.elements.length, 0))
console.log('逐次 apply 回执体量（字符）：')
for (const row of rows) {
  const ratio = (row.before / row.after).toFixed(1)
  console.log(`${row.call.padEnd(10)} slides=${String(row.slides).padStart(2)} before=${row.before.toLocaleString()} after=${row.after.toLocaleString()} (${ratio}x)`)
}
const beforeTotal = rows.reduce((sum, row) => sum + row.before, 0)
const afterTotal = rows.reduce((sum, row) => sum + row.after, 0)
console.log(`合计：before=${beforeTotal.toLocaleString()} after=${afterTotal.toLocaleString()} (${(beforeTotal / afterTotal).toFixed(1)}x)`)
console.log(`其中最后一次 apply 的紧凑基准（不含投影）=${JSON.stringify({ summary: summarizeDeck(deck, null) }).length.toLocaleString()} 字符（投影前）`)

