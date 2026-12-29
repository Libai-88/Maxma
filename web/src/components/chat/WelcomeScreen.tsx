import { ArrowUpRight, Code2, FileText, GitCompareArrows, Languages } from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import type { PointerEvent } from 'react'

const SUGGESTIONS = [
  {
    icon: FileText,
    title: '周报起草',
    desc: '进度、风险与下周计划一页说清',
    prompt: '帮我起草本周工作周报：覆盖进度、风险与下周计划，语气克制、先结论后过程。',
  },
  {
    icon: Code2,
    title: '代码梳理',
    desc: '目录结构与模块职责一目了然',
    prompt: '梳理当前项目的目录结构与核心模块职责，指出职责模糊或重复的部分。',
  },
  {
    icon: GitCompareArrows,
    title: '方案对比',
    desc: '先定判断标准，再下结论',
    prompt: '对比两个技术方案的优劣，先给判断标准再下结论，不确定的地方如实标注。',
  },
  {
    icon: Languages,
    title: '翻译润色',
    desc: '地道英文，保留原意与语气',
    prompt: '把一段中文润色成自然的英文，保留原意与语气，术语保持一致。',
  },
]

function trackSpotlight(event: PointerEvent<HTMLButtonElement>) {
  if (event.pointerType !== 'mouse') return
  const { offsetX, offsetY } = event.nativeEvent
  event.currentTarget.style.setProperty('--welcome-pointer-x', `${offsetX}px`)
  event.currentTarget.style.setProperty('--welcome-pointer-y', `${offsetY}px`)
}

export function WelcomeScreen({ onStart }: { onStart: (message: string) => void }) {
  const reducedMotion = useReducedMotion()

  return (
    <section className="welcome-screen shrink-0" aria-label="快速开始">
      <div className="welcome-screen-head">
        <span className="welcome-screen-label">快速开始</span>
        <span className="welcome-screen-hint">点一下填入输入框</span>
      </div>
      <div className="welcome-grid">
        {SUGGESTIONS.map(({ icon: Icon, title, desc, prompt }) => (
          <button
            key={title}
            type="button"
            title={prompt}
            onClick={() => onStart(prompt)}
            onPointerEnter={reducedMotion ? undefined : trackSpotlight}
            onPointerMove={reducedMotion ? undefined : trackSpotlight}
            className="welcome-card press-scale"
          >
            <span className="welcome-card-top">
              <span className="welcome-card-icon"><Icon className="size-4" aria-hidden /></span>
              <ArrowUpRight className="welcome-card-arrow size-4" aria-hidden />
            </span>
            <span className="welcome-card-title">{title}</span>
            <span className="welcome-card-desc">{desc}</span>
          </button>
        ))}
      </div>
    </section>
  )
}
