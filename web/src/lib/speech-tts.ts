/**
 * speech-tts.ts — 朗读前 Markdown 清洗、分句与流式增量切句缓冲（纯函数、可单测）。
 *
 * 直接拿模型原始输出喂 TTS 会念出星号、井号、长 URL 和代码块符号；
 * 这里先剥掉非朗读元素、只保留自然句读，并用最小首句字数防止流式回复 2 个字一卡一顿地碎读。
 */
const MAX_SENTENCE_LEN = 120
const MIN_STREAM_SENTENCE_LEN = 8

function hostOf(url: string): string {
  try { return new URL(url).hostname || '' } catch { return '' }
}

export function stripMarkdownForSpeech(input: string): string {
  if (!input) return ''
  let text = String(input)
  // 围栏代码块整段略过（不念代码符号）
  text = text.replace(/```[\s\S]*?(?:```|$)/g, ' ')
  // 图片转短提示，普通链接保留链接文字丢弃 URL
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_m, alt: string) => (alt.trim() ? `图片：${alt.trim()}，` : ''))
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  // 裸 URL 替换为域名（不念完整路径参数）
  text = text.replace(/https?:\/\/[^\s<>()。，！？；：、]+/g, (url) => {
    const address = url.replace(/[.!?;,]+$/, '')
    return hostOf(address) + url.slice(address.length)
  })
  // 贴纸与 HTML 标签、emoji
  text = text.replace(/\[表情:[^\]]*\]/g, ' ').replace(/<sticker:[^>]*>/gi, ' ').replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
  text = text.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]|\u{FE0F}/gu, '')
  // 表格分隔行丢弃、单元格竖线转逗号停顿
  text = text.split('\n').filter((line) => !/^\s*\|[\s:|-]+\|\s*$/.test(line)).map((line) => {
    if (line.includes('|')) return line.replace(/^\s*\||\|\s*$/g, '').replace(/\|/g, '，')
    return line
  }).join('\n')
  // 行首 markdown 标记与行内强调符
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '').replace(/^\s*>\s?/gm, '').replace(/^\s*[-*+]\s+/gm, '').replace(/^\s*\d+\.\s+/gm, '')
  text = text.replace(/(\*\*|__|~~|`)/g, '').replace(/\*([^*]+)\*/g, '$1')
  // 折叠空白、清理标点前的多余空格
  text = text.replace(/[ \t\r\f\v]+/g, ' ').replace(/ *\n+ */g, '\n')
  text = text.replace(/\s+([。！？，、；：,.!?;:])/g, '$1').replace(/([，、；：，])\s+/g, '$1').replace(/([。！？!?])\1+/g, '$1')
  return text.trim()
}

function splitLongPiece(piece: string): string[] {
  if (piece.length <= MAX_SENTENCE_LEN) return piece ? [piece] : []
  const byComma = piece.match(/[^,，、]+[,，、]?/g) || [piece]
  const out: string[] = []
  let cur = ''
  for (const part of byComma) {
    if (cur && cur.length + part.length > MAX_SENTENCE_LEN) { out.push(cur); cur = '' }
    if (part.length > MAX_SENTENCE_LEN) {
      if (cur) { out.push(cur); cur = '' }
      for (let i = 0; i < part.length; i += MAX_SENTENCE_LEN) out.push(part.slice(i, i + MAX_SENTENCE_LEN))
    } else {
      cur += part
    }
  }
  if (cur) out.push(cur)
  return out.filter((s) => s.trim().length > 0)
}

const QUOTE_END = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』']])
const SENTENCE_END = /[。！？!?]/
const STRUCTURAL_LINE = /^\n[ \t]*(?:\n|#{1,6}\s|[-*+]\s|\d+[.)]\s)/
const INNER_PAUSE = /[，、；;,：:]/
const ABBREVIATION_END = /\b(?:e\.g|i\.e|etc|vs|Mr|Ms|Dr|Prof)$/i
const HIDDEN_MARKDOWN = /```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|(?=\n)|$)|!?\[[^\]\n]*\]\([^\n)]*(?:\)|(?=\n)|$)|https?:\/\/[^\s<>()。，！？；：、]+/g

function speechScanText(raw: string) {
  // Keep offsets in the original buffer. Markdown stripping can remove arbitrarily many characters.
  return raw.replace(HIDDEN_MARKDOWN, (match) => {
    if (/^https?:\/\//.test(match)) {
      const address = match.replace(/[.!?;,]+$/, '')
      return ' '.repeat(address.length) + match.slice(address.length)
    }
    return ' '.repeat(match.length)
  })
}

function isSentenceEnd(text: string, index: number, finished: boolean) {
  const char = text[index]
  if (SENTENCE_END.test(char)) return true
  if (char !== '.' || (!finished && index === text.length - 1)) return false
  if (index + 1 < text.length && !/[\s”’」』]/.test(text[index + 1])) return false
  const before = text.slice(Math.max(0, index - 16), index)
  return !ABBREVIATION_END.test(before) && !/(?:^|\n)[ \t]*\d+$/.test(before)
}

function speechBreaks(raw: string, finished: boolean) {
  const text = speechScanText(raw)
  const cuts: Array<{ end: number; paragraph: boolean }> = []
  const quotes: string[] = []
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    const closing = QUOTE_END.get(char)
    if (closing) quotes.push(closing)
    if (char === quotes.at(-1)) quotes.pop()
    if (char === '\n' && quotes.length === 0 && STRUCTURAL_LINE.test(text.slice(index))) {
      cuts.push({ end: index + 1, paragraph: true })
      continue
    }
    if (!isSentenceEnd(text, index, finished)) continue
    let end = index + 1
    while (SENTENCE_END.test(text[end] ?? '')) end++
    while (quotes.length > 0 && text[end] === quotes.at(-1)) {
      quotes.pop()
      end++
    }
    if (quotes.length === 0) cuts.push({ end, paragraph: false })
    index = end - 1
  }
  return cuts
}

function readySpeech(raw: string, paragraph = false) {
  const clean = stripMarkdownForSpeech(raw).replace(/\n+/g, ' ')
  return paragraph && clean && !/[。！？.!?；;：:，,][”’」』]*$/.test(clean) ? clean + '。' : clean
}

function speechChunks(clean: string) {
  return splitLongPiece(clean).map((part) => part.trim()).filter(Boolean)
}

/** 在强句末或段落切开，保持句内停顿和原来的标点。 */
export function splitSpeechSentences(rawText: string): string[] {
  const result: string[] = []
  let offset = 0
  for (const cut of speechBreaks(rawText, true)) {
    result.push(...speechChunks(readySpeech(rawText.slice(offset, cut.end), cut.paragraph)))
    offset = cut.end
  }
  result.push(...speechChunks(readySpeech(rawText.slice(offset))))
  return result
}

/** 流式回复增量分句缓冲：攒够最小字数且遇到句末标点才 emit；回复结束时 flush 剩余尾巴。 */
export class SpeechSentenceBuffer {
  private buf = ''
  private enabled = true

  pushDelta(delta: string): string[] {
    if (!this.enabled || !delta) return []
    this.buf += delta
    const emitted: string[] = []
    let offset = 0
    for (const cut of speechBreaks(this.buf, false)) {
      const clean = readySpeech(this.buf.slice(offset, cut.end), cut.paragraph)
      if (clean.replace(/\s/g, '').length < MIN_STREAM_SENTENCE_LEN) continue
      emitted.push(...speechChunks(clean))
      offset = cut.end
    }
    this.buf = this.buf.slice(offset)
    if (this.buf.length >= MAX_SENTENCE_LEN * 1.5 && readySpeech(this.buf).length >= MAX_SENTENCE_LEN * 1.5) {
      const visible = speechScanText(this.buf)
      let boundary = -1
      for (let index = 0; index < visible.length; index++) {
        if (!INNER_PAUSE.test(visible[index])) continue
        const clean = readySpeech(this.buf.slice(0, index + 1))
        if (clean.length > MAX_SENTENCE_LEN) break
        if (clean.length >= MAX_SENTENCE_LEN / 2) boundary = index + 1
      }
      if (boundary > 0) {
        emitted.push(readySpeech(this.buf.slice(0, boundary)))
        this.buf = this.buf.slice(boundary)
      }
    }
    return emitted
  }

  flush(): string[] {
    const rest = this.buf
    this.buf = ''
    return splitSpeechSentences(rest)
  }

  clear(): void {
    this.buf = ''
    this.enabled = false
  }

  get pendingLength(): number {
    return this.buf.length
  }
}
