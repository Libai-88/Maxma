import { memo } from 'react'
import artwork from '@/assets/maxma-portrait.svg?no-inline'
import './assistant-portrait.css'

export type PortraitExpression = 'still' | 'listening' | 'thinking' | 'speaking'

// The static image keeps long conversation histories free of per-message SVG layers.
export const AssistantPortrait = memo(function AssistantPortrait({
  expression = 'still',
  surface = 'chat',
}: {
  expression?: PortraitExpression
  surface?: 'chat' | 'voice'
}) {
  if (surface === 'chat' && expression === 'still') {
    return <img className="assistant-portrait assistant-portrait--chat" src={artwork} width={26} height={26} alt="" aria-hidden="true" />
  }

  return (
    <svg
      className={`assistant-portrait assistant-portrait--${surface}`}
      viewBox={surface === 'voice' ? '19 17 220 220' : '0 0 256 256'}
      data-expression={expression}
      focusable="false"
      aria-hidden="true"
    >
      <g className="assistant-portrait__head">
        <use href={`${artwork}#maxma-portrait-base`} />
        <use className="assistant-portrait__brows" href={`${artwork}#maxma-expression-brows`} />
        <g className="assistant-portrait__eyes">
          <use href={`${artwork}#maxma-expression-eye-whites`} />
          <g className="assistant-portrait__gaze">
            <use href={`${artwork}#maxma-expression-irises`} />
            <use href={`${artwork}#maxma-expression-highlights`} />
          </g>
          <use href={`${artwork}#maxma-expression-lashes`} />
        </g>
        <use className="assistant-portrait__smile" href={`${artwork}#maxma-expression-smile`} />
        <path className="assistant-portrait__nose" d="M130 145c-1 3 0 4 3 3" />
        <path className="assistant-portrait__mouth" d="M124 159Q132 156 141 158Q139 168 132 168Q127 167 124 159Z" />
      </g>
    </svg>
  )
})
