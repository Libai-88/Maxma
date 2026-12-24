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
  text = text.replace(/```[\s\S]*?```/g, ' ')
  // 图片转短提示，普通链接保留链接文字丢弃 URL
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_m, alt: string) => (alt.trim() ? `图片：${alt.trim()}，` : ''))
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  // 裸 URL 替换为域名（不念完整路径参数）
  text = text.replace(/https?:\/\/[^\s<>()]+/g, (u) => hostOf(u) || '')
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

/** 按强句末标点切句，保留切点标点供 TTS 自然停顿；保护小数点与常见英文缩写。 */
export function splitSpeechSentences(rawText: string): string[] {
  const cleaned = stripMarkdownForSpeech(rawText).replace(/\n+/g, ' ')
  if (!cleaned) return []
  const protectedText = cleaned
    .replace(/\b(e\.g|i\.e|etc|vs|Mr|Ms|Dr|Prof)\./gi, (m) => m.replace(/\./g, '∯'))
    .replace(/(\d)\.(\d)/g, '$1∯$2')

  const pieces: string[] = []
  let start = 0
  const strong = /[。！？!?；;]|\.(?:\s+|$)/g
  let m: RegExpExecArray | null
  while ((m = strong.exec(protectedText))) {
    const end = m.index + m[0].length
    pieces.push(protectedText.slice(start, end))
    start = end
    while (start < protectedText.length && protectedText[start] === ' ') start++
    strong.lastIndex = start
  }
  if (start < protectedText.length) pieces.push(protectedText.slice(start))

  const out: string[] = []
  for (const p of pieces) {
    const restored = p.replace(/∯/g, '.').trim()
    if (restored) out.push(...splitLongPiece(restored).map((s) => s.trim()).filter(Boolean))
  }
  return out
}

/** 流式回复增量分句缓冲：攒够最小字数且遇到句末标点才 emit；回复结束时 flush 剩余尾巴。 */
export class SpeechSentenceBuffer {
  private buf = ''
  private enabled = true

  pushDelta(delta: string): string[] {
    if (!this.enabled || !delta) return []
    this.buf += delta
    // 攒到换行或句末标点且文本够长再切，避免半句被早读
    const emitted: string[] = []
    for (;;) {
      const probe = this.buf.slice(0, 600)
      const re = /[。！？!?；;\n]/g
      let end = -1
      let m: RegExpExecArray | null
      while ((m = re.exec(probe))) {
        const candEnd = m.index + 1
        if (probe.slice(0, candEnd).replace(/\s+/g, '').length >= MIN_STREAM_SENTENCE_LEN) { end = candEnd; break }
      }
      if (end < 0) break
      const candidate = this.buf.slice(0, end)
      this.buf = this.buf.slice(end)
      emitted.push(...splitLongPiece(stripMarkdownForSpeech(candidate)).map((s) => s.trim()).filter(Boolean))
    }
    // 超长未遇标点（如长列表项）按 120 字切一段先读，防首句等太久
    if (this.buf.length >= MAX_SENTENCE_LEN * 1.5) {
      const chunks = splitLongPiece(stripMarkdownForSpeech(this.buf).slice(0, MAX_SENTENCE_LEN))
      if (chunks[0]) { this.buf = this.buf.slice(chunks[0].length); emitted.push(chunks[0]) }
    }
    return emitted
  }

  flush(): string[] {
    const rest = this.buf
    this.buf = ''
    const sentences = splitSpeechSentences(rest)
    if (sentences.length === 0 && rest.replace(/\s+/g, '').length > 0) return [stripMarkdownForSpeech(rest)].filter(Boolean)
    return sentences
  }

  clear(): void {
    this.buf = ''
    this.enabled = false
  }

  get pendingLength(): number {
    return this.buf.length
  }
}
