import { describe, expect, test } from 'bun:test'

import { createDefaultProject, createShapeElement, createTextElement } from '../src/components/workbench/design/canvasModel.ts'
import { CANVAS_TEMPLATES, exportDesignSvg, importDesignSvg } from '../src/components/workbench/design/canvasSvg.ts'

describe('画布 SVG 与模板', () => {
  test('导出包含画板背景、文字与形状，并转义文本', () => {
    const project = createDefaultProject('测试 & 封面')
    project.elements = [
      createTextElement(100, 200, []),
      createShapeElement('rect', 20, 30, 200, 80, []),
      createShapeElement('ellipse', 300, 120, 120, 80, []),
    ]
    project.elements[0]!.name = '主标题'
    if (project.elements[0]?.type === 'text') project.elements[0].text = 'A & B <C>'
    const svg = exportDesignSvg(project)
    expect(svg).toContain('<svg xmlns=')
    expect(svg).toContain('width="1080" height="1080"')
    expect(svg).toContain('A &amp; B &lt;C&gt;')
    expect(svg).toContain('<rect')
    expect(svg).toContain('<ellipse')
    expect(svg).not.toContain('<g ')
  })

  test('导入常见 SVG 子集并报告不支持项', () => {
    const svg = `<svg width="800" height="600" viewBox="0 0 800 600">
      <rect x="10" y="20" width="120" height="80" fill="#C96F4A" rx="8"/>
      <circle cx="400" cy="300" r="50" fill="#2F5D7C"/>
      <line x1="100" y1="500" x2="700" y2="500" stroke="#16181D" stroke-width="2"/>
      <text x="20" y="120" font-size="40" fill="#16181D">你好 &amp; Maxma</text>
      <path d="M0 0 L10 10"/>
    </svg>`
    const result = importDesignSvg(svg)
    expect(result.width).toBe(800)
    expect(result.height).toBe(600)
    expect(result.elements).toHaveLength(4)
    expect(result.elements.map((element) => element.type).sort()).toEqual(['ellipse', 'line', 'rect', 'text'])
    expect(result.warnings.some((warning) => warning.includes('path'))).toBe(true)
    expect(result.elements.find((element) => element.type === 'text')?.text).toBe('你好 & Maxma')
  })

  test('导出再导入能保留元素数量与基本位置', () => {
    const project = createDefaultProject('往返')
    project.elements = [
      createTextElement(90, 140, []),
      createShapeElement('rect', 40, 60, 160, 90, []),
      createShapeElement('line', 0, 300, 500, 4, []),
    ]
    const result = importDesignSvg(exportDesignSvg(project))
    expect(result.elements).toHaveLength(3)
    const rect = result.elements.find((element) => element.type === 'rect')
    expect(rect).toMatchObject({ x: 40, y: 60, width: 160, height: 90 })
  })

  test('带渐变与投影的矩形导出 linearGradient 与 feDropShadow，且与屏幕同一套角度', () => {
    const project = createDefaultProject('渐变海报')
    const rect = createShapeElement('rect', 0, 0, 400, 200, [])
    if (rect.type === 'rect') {
      rect.gradient = { type: 'linear', angle: 180, from: '#F7F3EA', to: '#2F5D7C' }
      rect.shadow = { color: '#16181D', blur: 24, offsetX: 0, offsetY: 12, opacity: 0.18 }
    }
    project.elements = [rect]
    const svg = exportDesignSvg(project)
    expect(svg).toContain('<linearGradient')
    expect(svg).toContain('x1="200" y1="0" x2="200" y2="200"')
    expect(svg).toContain('stop-color="#F7F3EA"')
    expect(svg).toContain('stop-color="#2F5D7C"')
    expect(svg).toContain('fill="url(#grad-')
    expect(svg).toContain('<feDropShadow')
    expect(svg).toContain('stdDeviation="12"')
    expect(svg).toContain('filter="url(#sh-')
  })

  test('画板渐变写进 defs 并覆盖纯色背景', () => {
    const project = createDefaultProject('底色渐变')
    project.artboard.gradient = { type: 'linear', angle: 90, from: '#FFFFFF', to: '#E9E1D2' }
    const svg = exportDesignSvg(project)
    expect(svg).toContain('<defs>')
    expect(svg).toContain('grad-artboard')
    expect(svg).toContain('fill="url(#grad-artboard)"')
  })

  test('没有渐变与投影时导出不含 defs、滤镜与渐变（与旧输出一致）', () => {
    const project = createDefaultProject('纯净')
    project.elements = [createShapeElement('rect', 20, 30, 200, 80, [])]
    const svg = exportDesignSvg(project)
    expect(svg).not.toContain('<defs>')
    expect(svg).not.toContain('linearGradient')
    expect(svg).not.toContain('feDropShadow')
  })

  test('内置模板都有正尺寸与元素，且不含紫色', () => {
    expect(CANVAS_TEMPLATES.length).toBeGreaterThanOrEqual(2)
    for (const template of CANVAS_TEMPLATES) {
      expect(template.project.artboard.width).toBeGreaterThan(0)
      expect(template.project.elements.length).toBeGreaterThan(0)
      const serialized = JSON.stringify(template.project).toLowerCase()
      expect(serialized).not.toMatch(/#[0-9a-f]{0,2}(6a0dad|8a2be2|9370db|7b68ee|9400d3)/)
    }
  })
})
