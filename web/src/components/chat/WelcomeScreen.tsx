import { ArrowUpRight } from 'lucide-react'
import { DotLoader } from '@/components/ui/dot-loader'

const SUGGESTIONS: Array<{ title: string; prompt: string }> = [
  { title: '周报起草', prompt: '帮我起草本周工作周报：覆盖进度、风险与下周计划，语气克制、先结论后过程。' },
  { title: '代码梳理', prompt: '梳理当前项目的目录结构与核心模块职责，指出职责模糊或重复的部分。' },
  { title: '方案对比', prompt: '对比两个技术方案的优劣，先给判断标准再下结论，不确定的地方如实标注。' },
  { title: '翻译润色', prompt: '把一段中文润色成自然的英文，保留原意与语气，术语保持一致。' },
]

/** 空态欢迎屏。建议项走 onStart（预填输入框，不直发——用户需要补充项目名与时间范围）。 */
export function WelcomeScreen({ onStart }: { onStart: (message: string) => void }) {
  return (
    <div className="flex flex-1 items-center justify-center px-6 py-10 md:px-8">
      <div className="w-full max-w-[760px]">
        <span className="nd-eyebrow">start a thread</span>
        <h2 className="mt-3 max-w-[16ch] font-heading text-hero font-medium leading-[1.04] tracking-[-0.035em] text-foreground">
          今天想弄清楚什么？
        </h2>
        <p className="mt-4 max-w-[52ch] text-body leading-relaxed text-muted-foreground">
          先给出判断，再展开过程；不确定的地方如实标注。选一个起点，内容会填入输入框，你可以先补充上下文。
        </p>

        <div className="mt-9 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {SUGGESTIONS.map((s, index) => (
            <button
              key={s.title}
              type="button"
              onClick={() => onStart(s.prompt)}
              className="group flex min-h-[132px] flex-col rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-4 text-left transition-colors duration-fast ease-standard hover:border-[var(--nd-rule-strong)] hover:bg-[var(--nd-paper-raised)]"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="nd-index">0{index + 1}</span>
                <ArrowUpRight className="size-3.5 text-muted-foreground opacity-0 transition-opacity duration-fast ease-standard group-hover:opacity-100" aria-hidden />
              </span>
              <span className="mt-3 text-ui font-medium text-foreground group-hover:text-primary">{s.title}</span>
              <span className="mt-1.5 line-clamp-2 block text-caption leading-relaxed text-muted-foreground">{s.prompt}</span>
            </button>
          ))}
        </div>

        <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-[var(--nd-rule)] pt-3 font-mono text-micro text-muted-foreground">
          <DotLoader />
          <span>输入 / 查看全部命令</span>
          <span className="ml-auto hidden sm:inline">Enter 发送 · Shift + Enter 换行</span>
        </div>
      </div>
    </div>
  )
}
