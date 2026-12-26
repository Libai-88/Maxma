import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { WelcomeScreen } from '../src/components/chat/WelcomeScreen'

const srcDir = path.resolve(import.meta.dir, '..', 'src')
const readSrc = (rel: string) => readFileSync(path.join(srcDir, rel), 'utf8').replace(/\r\n/g, '\n')

function remToken(css: string, name: string): number {
  const m = css.match(new RegExp(`${name}:\\s*calc\\(([0-9.]+)rem\\s*\\*`))
  if (!m) throw new Error(`token ${name} not found`)
  return Number(m[1]) * 16
}

describe('首页空态排版与可读字号底线（防回退窄带与蚂蚁字）', () => {
  const theme = readSrc('index.css')
  const kanna = readSrc('kanna.css')
  const nightDesk = readSrc('night-desk.css')

  test('基础可读字号阶梯不得低于下限：micro>=12 / caption>=13 / ui>=14 / body>=16', () => {
    expect(remToken(theme, '--text-micro')).toBeGreaterThanOrEqual(12)
    expect(remToken(theme, '--text-caption')).toBeGreaterThanOrEqual(13)
    expect(remToken(theme, '--text-meta')).toBeGreaterThanOrEqual(13)
    expect(remToken(theme, '--text-ui')).toBeGreaterThanOrEqual(14)
    expect(remToken(theme, '--text-body')).toBeGreaterThanOrEqual(16)
  })

  test('空态三件套共享响应式宽度变量与水平内边距，不再焊死 760px 窄带', () => {
    expect(kanna).toContain('--empty-content-max: clamp(680px, 48vw, 980px);')
    expect(kanna).toContain('.kanna-shell .chat-column[data-empty="true"] .chat-input-inner')
    const heroBlock = kanna.split('.kanna-shell .empty-hero-heading {')[1]?.split('}')[0] || ''
    expect(heroBlock).not.toContain('760px')
    expect(heroBlock).toContain('padding-inline: var(--empty-pad);')
    expect(heroBlock).toContain('max-width: calc(var(--empty-content-max) + 2 * var(--empty-pad));')
  })

  test('空态副标题使用 subtitle 字号且模型上下文收进 Hero 内，对话流宽度与输入框对齐', () => {
    const proseBlock = nightDesk.split('.nd-prose {')[1]?.split('}')[0] || ''
    expect(proseBlock).toContain('font-size: var(--text-body);')
    const pBlock = kanna.split('.kanna-shell .empty-hero-heading p {')[1]?.split('}')[0] || ''
    expect(pBlock).toContain('font-size: var(--text-subtitle);')
    const heroComp = readSrc('components/chat/KannaEmptyState.tsx')
    const kannaBranch = heroComp.split('if (kanna) {')[1]?.split('\n  }')[0] || ''
    expect(kannaBranch).toContain('<EmptyContext />')
    const chatView = readSrc('views/ChatView.tsx')
    expect(chatView).not.toContain('<EmptyContext />')
    const chatWindow = readSrc('components/chat/ChatWindow.tsx')
    expect(chatWindow).not.toContain('max-w-[760px]')
    expect(kanna).toContain('max-width: min(960px, 100%);')
  })

  test('WelcomeScreen 渲染结构化起步卡：图标 + 标题 + 无孤字短说明，点击契约不变', () => {
    const html = renderToStaticMarkup(createElement(WelcomeScreen, { onStart: () => {} }))
    expect((html.match(/class="welcome-card /g) || []).length).toBe(4)
    expect((html.match(/class="welcome-card-title"/g) || []).length).toBe(4)
    expect((html.match(/class="welcome-card-desc"/g) || []).length).toBe(4)
    const src = readSrc('components/chat/WelcomeScreen.tsx')
    expect(src).toContain('onClick={() => onStart(prompt)}')
    const descs = Array.from(src.matchAll(/desc:\s*'([^']+)'/g)).map((m) => m[1])
    expect(descs.length).toBe(4)
    for (const d of descs) expect(d.length).toBeLessThanOrEqual(14)
  })

  test('三形态全屏返回入口不在左下角压侧栏，且不使用毛玻璃声明', () => {
    const root = readSrc('views/companion/CompanionRoot.tsx')
    expect(root).not.toContain('companion-full-controls fixed" style={{ left:')
    const panelCss = readSrc('companion-panel.css')
    const ctrlBlock = panelCss.split('.companion-full-controls {')[1]?.split('}')[0] || ''
    expect(ctrlBlock).not.toContain('backdrop-filter')
  })
})
