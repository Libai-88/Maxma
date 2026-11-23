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
    <div className="flex flex-1 items-start justify-start p-6 pt-10 md:p-8">
      <div className="w-full max-w-2xl">
        <div className="flex items-center gap-2 border-b border-[var(--nd-rule-strong)] pb-2">
          <span className="nd-eyebrow">对话 / 01</span>
          <span className="h-px flex-1 bg-[var(--nd-rule)]" aria-hidden />
        </div>
        <h2 className="nd-title mt-6">今天想弄清楚什么？</h2>
        <p className="mt-3 max-w-[46ch] text-body leading-relaxed text-muted-foreground">
          先结论再过程，不确定的地方如实标注。建议点击后会填入输入框，你可以先补充上下文。
        </p>
        <div className="mt-8 grid grid-cols-1 gap-x-8 sm:grid-cols-2">
          {SUGGESTIONS.map((s, index) => (
            <button
              key={s.title}
              type="button"
              onClick={() => onStart(s.prompt)}
              className="group grid grid-cols-[2rem_minmax(0,1fr)] gap-2 border-t border-[var(--nd-rule)] py-3 text-left"
            >
              <span className="nd-index pt-0.5">0{index + 1}</span>
              <span className="min-w-0">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="text-ui font-medium text-foreground group-hover:text-primary">{s.title}</span>
                  <span className="font-mono text-micro text-muted-foreground opacity-0 transition-opacity duration-fast ease-standard group-hover:opacity-100">填入 →</span>
                </span>
                <span className="mt-1 line-clamp-2 block text-caption leading-relaxed text-muted-foreground">{s.prompt}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="mt-8 flex items-center gap-3 border-t border-[var(--nd-rule)] pt-3 font-mono text-micro text-muted-foreground">
          <DotLoader />
          <span>输入 / 查看全部命令</span>
        </div>
      </div>
    </div>
  )
}
