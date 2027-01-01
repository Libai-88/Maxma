import { ArrowUpRight, Code2, FileText, GitCompareArrows, Languages, Plus } from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import type { PointerEvent } from 'react'

const SUGGESTIONS = [
  {
    icon: FileText,
    title: '周报起草',
    desc: '这周做了啥、卡在哪、下周怎么走',
    prompt: '帮我起草本周工作周报：覆盖进度、风险与下周计划，语气克制、先结论后过程。',
  },
  {
    icon: GitCompareArrows,
    title: '方案对比',
    desc: '把两条路摆一起，看看各有什么取舍',
    prompt: '对比两个技术方案的优劣，先给判断标准再下结论，不确定的地方如实标注。',
  },
  {
    icon: Code2,
    title: '代码梳理',
    desc: '先看看这个项目是怎么搭起来的',
    prompt: '梳理当前项目的目录结构与核心模块职责，指出职责模糊或重复的部分。',
  },
  {
    icon: Languages,
    title: '翻译润色',
    desc: '英文写顺一点，原来的意思还在',
    prompt: '把一段中文润色成自然的英文，保留原意与语气，术语保持一致。',
  },
]

function trackSpotlight(event: PointerEvent<HTMLButtonElement>) {
  if (event.pointerType !== 'mouse') return
  const { offsetX, offsetY } = event.nativeEvent
  event.currentTarget.style.setProperty('--welcome-pointer-x', `${offsetX}px`)
  event.currentTarget.style.setProperty('--welcome-pointer-y', `${offsetY}px`)
}

export function WelcomeScreen({ desk = false, onStart }: { desk?: boolean; onStart: (message: string) => void }) {
  const reducedMotion = useReducedMotion()
  const Action = desk ? Plus : ArrowUpRight
  const renderCard = ({ icon: Icon, title, desc, prompt }: (typeof SUGGESTIONS)[number]) => (
    <button
      key={title}
      type="button"
      title={prompt}
      onClick={() => onStart(prompt)}
      onPointerEnter={desk || reducedMotion ? undefined : trackSpotlight}
      onPointerMove={desk || reducedMotion ? undefined : trackSpotlight}
      className="welcome-card press-scale"
    >
      <span className="welcome-card-top">
        <span className="welcome-card-icon"><Icon className="size-4" aria-hidden /></span>
        <Action className="welcome-card-arrow size-4" aria-hidden />
      </span>
      <span className="welcome-card-title">{title}</span>
      <span className="welcome-card-desc">{desc}</span>
    </button>
  )

  return (
    <section className="welcome-screen shrink-0" aria-label={desk ? '起步模板' : '快速开始'}>
      <div className="welcome-screen-head">
        {desk ? <h3 className="welcome-screen-label">起步模板</h3> : <span className="welcome-screen-label">快速开始</span>}
        <span className="welcome-screen-hint">{desk ? '放进草稿，接着改' : '点一条，接着写'}</span>
      </div>
      <div className="welcome-grid">
        {(desk ? SUGGESTIONS.slice(0, 2) : SUGGESTIONS).map(renderCard)}
      </div>
      {desk && (
        <details className="border-t border-[var(--nd-rule)]">
          <summary className="cursor-pointer rounded-sm px-1.5 py-2 text-caption text-muted-foreground">更多模板</summary>
          <div className="welcome-grid">{SUGGESTIONS.slice(2).map(renderCard)}</div>
        </details>
      )}
    </section>
  )
}
