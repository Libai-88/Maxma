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

  it('流式排版换行与分号不截断一句话，等引号合拢再读', () => {
    const buffer = new SpeechSentenceBuffer()
    expect(buffer.pushDelta('我先核对这个版本，\n再告诉你具体哪里有变化；')).toEqual([])
    expect(buffer.pushDelta('最后补一句：“你可以随时停下来问我。')).toEqual([])
    expect(buffer.pushDelta('”')).toEqual(['我先核对这个版本，再告诉你具体哪里有变化；最后补一句：“你可以随时停下来问我。”'])
  })

  it('代码围栏跨增量时不会念出其中的句号、问号或命令', () => {
    const buffer = new SpeechSentenceBuffer()
    expect(buffer.pushDelta('我准备先看一下。\n```js\nconsole.log("要念代码吗？");')).toEqual(['我准备先看一下。'])
    expect(buffer.pushDelta('\n```\n检查完我再告诉你结果。')).toEqual(['检查完我再告诉你结果。'])
    expect(buffer.flush()).toEqual([])
  })

  it('数字、缩写与链接不切错，段落自己有停顿', () => {
    expect(splitSpeechSentences('请访问 https://example.com/help。版本是 3.14。\n\n还有一件事'))
      .toEqual(['请访问 example.com。', '版本是 3.14。', '还有一件事'])
    expect(splitSpeechSentences('先看这里的第一点\n\n再看另外一件事'))
      .toEqual(['先看这里的第一点。', '再看另外一件事'])
  })

  it('超长增量在清洗后仍按原始位置消费，避免重复朗读或吞掉尾巴', () => {
    const buffer = new SpeechSentenceBuffer()
    const prefix = '这是一段可以连贯朗读的中文内容'.repeat(6)
    const suffix = '这是后面应该只读一次的内容'.repeat(8)
    const first = buffer.pushDelta(`**${prefix}**，${suffix}`)
    expect(first).toEqual([`${prefix}，`])
    expect(buffer.flush()).toEqual([suffix])
  })
})
