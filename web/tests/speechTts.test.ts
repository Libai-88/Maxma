import { describe, expect, it } from 'bun:test'
import { SpeechSentenceBuffer, splitSpeechSentences, stripMarkdownForSpeech } from '../src/lib/speech-tts'

describe('朗读 Markdown 清洗与分句', () => {
  it('代码块不念符号、链接只读文字丢 URL、贴纸与图片处理正确、表格竖线转停顿', () => {
    const raw = '## 标题\n请访问 [文档](https://example.com/a?b=1) 和 https://openai.com/research。\n```js\nconsole.log("星号")\n```\n![示意图](a.png)\n| 项目 | 数值 |\n|---|---|\n| 甲 | 1.5 |\n[表情:微笑]<sticker:x> **重点**'
    const clean = stripMarkdownForSpeech(raw)
    expect(clean).not.toContain('console.log')
    expect(clean).not.toContain('```')
    expect(clean).not.toContain('example.com')
    expect(clean).toContain('文档')
    expect(clean).toContain('openai.com')
    expect(clean).toContain('图片：示意图')
    expect(clean).toContain('项目，数值')
    expect(clean).not.toContain('|')
    expect(clean).not.toContain('表情:')
    expect(clean).not.toContain('**')
  })

  it('小数点 3.14 与 e.g. 不误切，句号问号正常切且保留标点', () => {
    const s = splitSpeechSentences('圆周率是3.14，版本e.g. v2。今天好吗？很好！')
    expect(s).toEqual(['圆周率是3.14，版本e.g. v2。', '今天好吗？', '很好！'])
  })

  it('超长句（>120字）优先按逗号再切并保证非空', () => {
    const long = '这是一个很长的句子需要分段来读'.repeat(15) + '，' + '后半句也很长用来触发切分'.repeat(15) + '，最后结尾。'
    const s = splitSpeechSentences(long)
    expect(s.length).toBeGreaterThan(2)
    for (const part of s) {
      expect(part.length).toBeGreaterThan(0)
      expect(part.length).toBeLessThanOrEqual(120)
    }
  })

  it('流式增量缓冲：短句不碎读、攒够 ≥8 字遇标点才 emit、结束 flush 保留 1 字语气词', () => {
    const b = new SpeechSentenceBuffer()
    expect(b.pushDelta('好')).toEqual([])
    expect(b.pushDelta('。')).toEqual([]) // 1 字「好」中途不单独碎读
    expect(b.pushDelta('今天我们测试语音朗读效果。')).toEqual(['好。今天我们测试语音朗读效果。'])
    expect(b.pushDelta('第二句还在输入')).toEqual([])
    expect(b.flush()).toEqual(['第二句还在输入'])
    const b2 = new SpeechSentenceBuffer()
    b2.pushDelta('好')
    expect(b2.flush()).toEqual(['好'])
    b2.pushDelta('忽略后续')
    expect(b2.clear()).toBeUndefined()
    expect(b2.pushDelta('不再输出。')).toEqual([])
  })
})
