/**
 * GenUiSpikeView — 生成式 UI 接入验证页（spike，非产品功能）。
 *
 * ## 它验证什么
 *
 * 三件事，缺一不可：
 *   1. 模型真能按 OpenUI Lang 输出（提示词是 `library.prompt()` 生成的）；
 *   2. `<Renderer>` 能在 Maxma 的 Vite SPA + React 19 里跑起来；
 *   3. 生成出的组件能套用本仓设计 token 而不被样式守卫判违规。
 *
 * ## 为什么经后端转发
 *
 * 本机 Magpie 网关不回 CORS 头，浏览器直连被拦（实测 `Failed to fetch`）。
 * 改由 `/api/genui-spike/stream` 转发——这也更接近真实架构：模型调用本就
 * 该在服务端发生。spike 不接 pi 内核，避免把「验证 SDK」和「改会话链路」
 * 混在一起，失败只影响这一页。
 */
import { useMemo, useRef, useState } from 'react'
import { Renderer } from '@openuidev/react-lang'
import { Play, Square } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { PageFrame, PageHeader, PageSection } from '@/components/layout/PageFrame'
import { createLogger } from '@/utils/logger'
import { ensureTokenLoaded, getToken } from '@/api'
import { genUiLibrary, genUiSystemPrompt } from '@/genui/library'
import { handleGenUiAction, type GenUiActionEvent } from '@/genui/actionHandler'
import { genUiToolProvider, logQueryResult } from '@/genui/dataSources'

const log = createLogger('genui-spike')

const UPSTREAM_BASE = 'http://127.0.0.1:3425/v1'
const SPIKE_MODEL = 'auto/deepseek-v4.1-flash'

/**
 * 离线样张：不经过模型，直接把一份手写的 OpenUI Lang 交给渲染器。
 * 用来在开发/验收时看全组件套（指标、表格、柱/折线、列表、选择组、按钮）的观感，
 * 也可以给视觉回归当固定输入（`/genui-spike?sample=1`）。
 */
const GENUI_SAMPLE = [
  'root = Stack([m1, m2, m3, t1, c1, c2, l1, g1, b1])',
  'm1 = Metric("本周提交", "128", "+12% 较上周")',
  'm2 = Metric("平均首字延迟", "0.84s", "语音直通车道")',
  'm3 = Metric("缓存命中率", "93.5%", "KV 前缀复用")',
  't1 = Table(["文件", "变更", "行数", "状态"], [["App.tsx", "+42", "1820", "已通过"], ["theme.ts", "+18 / -6", "276", "已通过"], ["orb.css", "-9", "412", "待复核"], ["genui.tsx", "+64", "540", "已通过"]], "本轮改动统计")',
  'c1 = BarChart({title: "一周提交", data: [{day: "周一", n: 12}, {day: "周二", n: 18}, {day: "周三", n: 9}, {day: "周四", n: 24}, {day: "周五", n: 15}], xKey: "day", series: [{key: "n", label: "提交数"}]})',
  'c2 = LineChart({title: "响应延迟趋势", data: [{day: "周一", ms: 420}, {day: "周二", ms: 380}, {day: "周三", ms: 510}, {day: "周四", ms: 300}, {day: "周五", ms: 260}], xKey: "day", series: [{key: "ms", label: "毫秒"}]})',
  'l1 = List(["悬浮球改用云朵形，声压联动", "控件表补齐禁用与屏外状态", "系统提示词去冗余 31.8%"], true)',
  'g1 = ChoiceGroup("接下来先做哪一项？", ["主题与层次升级", "生成式 UI 卡片化", "前端稳定性排查"])',
  'b1 = ActionButton("复制本轮摘要", @CopyText("Maxma 2.8.28 前端视觉升级"))',
].join('\n')

const PRESETS = [
  '用指标卡和表格，展示一个前端项目的构建统计：3 个指标 + 5 行文件改动，最后加一个「复制改动摘要」按钮。',
  '把「引入生成式 UI 的收益」列成要点列表，4 条，带序号。',
  '用选择组问我接下来做哪件事，给 3 个选项，每个选项点击后把选择发回对话。',
  '用 Query 读真实数据：展示活动统计的指标卡 + 最近 10 条活动记录表格。',
]

export default function GenUiSpikeView() {
  const [output, setOutput] = useState(() => (
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('sample') ? GENUI_SAMPLE : ''
  ))
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState('')
  const [prompt, setPrompt] = useState(PRESETS[0]!)
  const [actionLog, setActionLog] = useState<string[]>([])
  const [reply, setReply] = useState('')
  const abortRef = useRef<AbortController | null>(null)

  /**
   * 包一层日志：`Query` 的调用发生在渲染器内部，出问题时页面只是空白，
   * 没有任何线索。这里把「哪个工具、返回多大」记进控制台，便于归因。
   * 用 useMemo 保持引用稳定——每次渲染换新对象会让运行时重跑所有查询。
   */
  const wrappedToolProvider = useMemo(() => {
    const wrapped: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {}
    for (const [name, fn] of Object.entries(genUiToolProvider)) {
      wrapped[name] = async (args) => {
        try {
          const result = await fn(args)
          logQueryResult(name, result)
          return result
        } catch (e) {
          log.warn(`[query] ${name} 失败:`, e)
          throw e
        }
      }
    }
    return wrapped
  }, [])

  async function run() {
    if (streaming) return
    setOutput('')
    setError('')
    setStreaming(true)
    const controller = new AbortController()
    abortRef.current = controller
    try {
      await ensureTokenLoaded()
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      const token = getToken()
      if (token) headers['X-Maxma-Token'] = token

      const resp = await fetch('/api/genui-spike/stream', {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          base_url: UPSTREAM_BASE,
          model: SPIKE_MODEL,
          system: genUiSystemPrompt,
          prompt,
        }),
      })
      if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`)
      if (!resp.body) throw new Error('响应没有 body（不支持流式？）')

      const reader = resp.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let acc = ''

      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed.startsWith('data:')) continue
          const data = trimmed.slice(5).trim()
          if (data === '[DONE]') continue
          try {
            const chunk = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }> }
            const delta = chunk.choices?.[0]?.delta?.content
            if (delta) {
              acc += delta
              setOutput(acc)
            }
          } catch {
            /* 上游偶尔发不完整帧，忽略即可 */
          }
        }
      }
      log.info('spike 完成，共', acc.length, '字符')
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg)
      log.warn('spike 失败:', msg)
    } finally {
      setStreaming(false)
      abortRef.current = null
    }
  }

  function stop() {
    abortRef.current?.abort()
    abortRef.current = null
    setStreaming(false)
  }

  return (
    <PageFrame>
      <PageHeader
        title="生成式 UI 验证"
        description="使用白名单组件渲染 OpenUI Lang，并校验组件参数。"
      />

      <PageSection title="输入">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p, i) => (
              <Button
                key={i}
                size="xs"
                variant={prompt === p ? 'default' : 'outline'}
                onClick={() => setPrompt(p)}
                disabled={streaming}
              >
                预设 {i + 1}
              </Button>
            ))}
            <Button
              size="xs"
              variant="outline"
              onClick={() => { setError(''); setOutput(GENUI_SAMPLE) }}
              disabled={streaming}
            >
              离线样张
            </Button>
          </div>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            disabled={streaming}
            rows={3}
            aria-label="生成式 UI 提示词"
            className="w-full resize-y border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-micro text-foreground"
          />
          <div className="flex items-center gap-1.5">
            <Button size="sm" onClick={() => void run()} disabled={streaming || !prompt.trim()}>
              <Play className="mr-1 size-3.5" />生成
            </Button>
            {streaming && (
              <Button size="sm" variant="ghost" onClick={stop}>
                <Square className="mr-1 size-3.5" />停止
              </Button>
            )}
            <span className="font-mono text-micro text-muted-foreground">
              {SPIKE_MODEL} · {output.length} 字符
            </span>
          </div>
        </div>
      </PageSection>

      {error && (
        <PageSection title="错误">
          <p role="alert" className="font-mono text-meta text-destructive">{error}</p>
        </PageSection>
      )}

      <PageSection title="渲染结果">
        {output ? (
          <Renderer
            response={output}
            library={genUiLibrary}
            isStreaming={streaming}
            toolProvider={wrappedToolProvider}
            onAction={(event) => {
              const e = event as unknown as GenUiActionEvent
              setActionLog((prev) => [`${e.type} ${JSON.stringify(e.params ?? {})}`, ...prev].slice(0, 8))
              void handleGenUiAction(e, {
                sendToChat: (message) => {
                  setPrompt(message)
                  setReply(`已回填到输入框：「${message}」`)
                },
              })
            }}
            onError={(errors) => log.warn('parse errors:', errors)}
          />
        ) : (
          <p className="text-meta text-muted-foreground">还没有输出。点「生成」开始。</p>
        )}
      </PageSection>

      {actionLog.length > 0 && (
        <PageSection title="动作事件">
          <div className="flex flex-col gap-0.5">
            {reply && <p className="text-meta text-success">{reply}</p>}
            {actionLog.map((line, i) => (
              <p key={i} className="font-mono text-micro text-muted-foreground">{line}</p>
            ))}
          </div>
        </PageSection>
      )}

      {output && (
        <PageSection title="原始 OpenUI Lang">
          <pre className="max-h-56 overflow-auto scrollbar-thin border-y border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] p-2 font-mono text-micro leading-relaxed text-muted-foreground">
            {output}
          </pre>
        </PageSection>
      )}
    </PageFrame>
  )
}
