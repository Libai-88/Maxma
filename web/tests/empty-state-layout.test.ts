import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync, type Dirent } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { WelcomeScreen } from '../src/components/chat/WelcomeScreen'

const srcDir = path.resolve(import.meta.dir, '..', 'src')
const readSrc = (rel: string) => readFileSync(path.join(srcDir, rel), 'utf8').replace(/\r\n/g, '\n')

function remToken(css: string, name: string): number {
  const m = css.match(new RegExp(`${name}:\\s*(?:max\\([^,]+,\\s*)?calc\\(([0-9.]+)rem\\s*\\*`))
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
    expect(theme).toContain('--text-micro: max(12px, calc(0.75rem * var(--fs-ui-scale)));')
  })

  test('空态与会话态共享 --chat-measure 与 --chat-gutter，首条消息后容器零跳变', () => {
    expect(kanna).toContain('--chat-measure: 960px;')
    expect(kanna).toContain('--chat-gutter: clamp(16px, 4vw, 36px);')
    const heroBlock = kanna.split('.kanna-shell .empty-hero-heading {')[1]?.split('}')[0] || ''
    expect(heroBlock).toContain('width: calc(100% - 2 * var(--chat-gutter));')
    expect(heroBlock).toContain('max-width: var(--chat-measure);')
    expect(heroBlock).toContain('padding: 0;')
    expect(kanna).toMatch(/\.kanna-shell \.chat-thread \{\s*max-width: var\(--chat-measure\);\s*\}/)
    expect(kanna).toMatch(/\.kanna-shell \.chat-input-inner \{\s*max-width: var\(--chat-measure\);\s*\}/)
    expect(kanna).not.toContain('.chat-column[data-empty="true"] .chat-input-inner')
    expect(kanna).not.toContain('--empty-content-max')
    const welcomeKanna = kanna.split('.kanna-shell .welcome-screen {')[1]?.split('}')[0] || ''
    expect(welcomeKanna).toContain('max-width: var(--chat-measure);')
    const mobileKanna = kanna.split('@media (max-width: 900px) {')[1] || ''
    expect(mobileKanna).toContain('width: 100%;')
    expect(mobileKanna).not.toContain('width: calc(100% - 1.5rem);')
  })

  test('页标题与空态主标题统一 title 档位，不使用跨断点漂移的 vw/vh clamp', () => {
    const pageShell = readSrc('page-shell.css')
    const settingsShell = readSrc('settings-shell.css')
    for (const css of [pageShell, kanna, settingsShell]) {
      const blocks = css.match(/[^{}]*\.page-title\s*\{[^}]*\}/g) || []
      expect(blocks.length).toBeGreaterThan(0)
      for (const b of blocks) expect(b).toContain('font-size: var(--text-title);')
    }
    const h2Blocks = kanna.match(/[^{}]*\.empty-hero-heading h2\s*\{[^}]*\}/g) || []
    expect(h2Blocks.length).toBeGreaterThan(0)
    for (const b of h2Blocks) expect(b).toContain('font-size: var(--text-title);')
  })

  test('所有 CSS font-size 使用 --text-* token（无 rem/px/clamp 字面量绕过）', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true }) as Dirent[]) {
        const p = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(p)
        else if (entry.name.endsWith('.css')) files.push(p)
      }
    }
    walk(srcDir)
    for (const f of files) {
      const clean = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
      for (const m of clean.matchAll(/font-size\s*:\s*([^;{}]+)/g)) {
        const value = m[1].trim().replace(/\s+/g, ' ')
        const ok = /^var\(--text-[a-z-]+\)$/.test(value) || value === 'inherit' || /^\d*\.?\d+em$/.test(value)
        expect(ok, `${path.basename(f)}: font-size: ${value}`).toBe(true)
      }
    }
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
