const SUGGESTIONS: Array<{ title: string; prompt: string }> = [
  { title: '周报起草', prompt: '帮我起草本周工作周报：覆盖进度、风险与下周计划，语气克制、先结论后过程。' },
  { title: '代码梳理', prompt: '梳理当前项目的目录结构与核心模块职责，指出职责模糊或重复的部分。' },
  { title: '方案对比', prompt: '对比两个技术方案的优劣，先给判断标准再下结论，不确定的地方如实标注。' },
  { title: '翻译润色', prompt: '把一段中文润色成自然的英文，保留原意与语气，术语保持一致。' },
]

export function WelcomeScreen({ onStart }: { onStart: (message: string) => void }) {
  return (
    <div className="welcome-screen flex shrink-0 flex-wrap justify-center gap-x-2 px-3 sm:gap-x-5">
      {SUGGESTIONS.map(({ title, prompt }) => (
        <button
          key={title}
          type="button"
          title={prompt}
          onClick={() => onStart(prompt)}
          className="min-h-9 rounded-md px-2 py-2 text-ui text-muted-foreground transition-colors duration-fast ease-standard hover:bg-accent hover:text-link"
        >
          {title}
        </button>
      ))}
    </div>
  )
}
