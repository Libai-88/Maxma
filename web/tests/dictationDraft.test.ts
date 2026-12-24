import { describe, expect, it } from 'bun:test'
import { composeDictationText, initialDictationDraft, reduceDictationDraft, type DraftAction } from '../src/lib/dictation-draft'

const KEY = 'session-A'

function run(actions: DraftAction[], key = KEY) {
  let s = initialDictationDraft('已有草稿')
  for (const a of actions) s = reduceDictationDraft(s, a, key)
  return { state: s, text: composeDictationText(s) }
}

describe('听写草稿合成状态机', () => {
  it('连续 partial 只整段替换，绝不重复堆字', () => {
    const { text } = run([
      { type: 'partial', text: '你好', sessionKey: KEY },
      { type: 'partial', text: '你好世界', sessionKey: KEY },
      { type: 'partial', text: '你好世界今天', sessionKey: KEY },
    ])
    expect(text).toBe('已有草稿 你好世界今天')
  })

  it('final 落定后清空 interim，多次 partial 后文本长度不膨胀', () => {
    const { state, text } = run([
      { type: 'partial', text: '今天天气', sessionKey: KEY },
      { type: 'partial', text: '今天天气真不错', sessionKey: KEY },
      { type: 'final', text: '今天天气真不错。', sessionKey: KEY },
      { type: 'partial', text: '我们', sessionKey: KEY },
    ])
    expect(text).toBe('已有草稿 今天天气真不错。 我们')
    expect(state.committedFinals).toEqual(['今天天气真不错。'])
    expect(state.interimText).toBe('我们')
  })

  it('多句 final 按中文习惯衔接（中文间不插空格，中英衔接补空格），相同 final 去重', () => {
    const { state, text } = run([
      { type: 'final', text: '你好，', sessionKey: KEY },
      { type: 'final', text: '你好，', sessionKey: KEY },
      { type: 'final', text: '这是测试', sessionKey: KEY },
      { type: 'final', text: 'hello', sessionKey: KEY },
      { type: 'final', text: 'world', sessionKey: KEY },
    ])
    expect(state.committedFinals).toEqual(['你好，', '这是测试', 'hello', 'world'])
    expect(text).toBe('已有草稿 你好，这是测试 hello world')
  })

  it('空 baseText 时直接输出语音内容', () => {
    let s = initialDictationDraft('')
    s = reduceDictationDraft(s, { type: 'final', text: '直接说话', sessionKey: KEY }, KEY)
    expect(composeDictationText(s)).toBe('直接说话')
  })

  it('用户边听边手动改字：手动文本成为新 base，旧 final 与 interim 清空，后续语音接在手动文本后', () => {
    let s = initialDictationDraft('原始草稿')
    s = reduceDictationDraft(s, { type: 'final', text: '第一段', sessionKey: KEY }, KEY)
    s = reduceDictationDraft(s, { type: 'partial', text: '正在说第二段', sessionKey: KEY }, KEY)
    s = reduceDictationDraft(s, { type: 'manual', text: '原始草稿 第一段加上手动修改' }, KEY)
    expect(composeDictationText(s)).toBe('原始草稿 第一段加上手动修改')
    s = reduceDictationDraft(s, { type: 'final', text: '补充一句', sessionKey: KEY }, KEY)
    expect(composeDictationText(s)).toBe('原始草稿 第一段加上手动修改 补充一句')
  })

  it('旧 sessionKey 的迟到 partial / final 一律忽略，不污染新会话草稿', () => {
    const { text } = run([
      { type: 'partial', text: '新会话语音', sessionKey: KEY },
      { type: 'partial', text: '旧会话脏数据', sessionKey: 'session-OLD' },
      { type: 'final', text: '旧会话final', sessionKey: 'session-OLD' },
    ], KEY)
    expect(text).toBe('已有草稿 新会话语音')
  })

  it('cancel/reset 恢复原 baseText', () => {
    const s0 = initialDictationDraft('原样')
    const s1 = reduceDictationDraft(s0, { type: 'partial', text: '未确认', sessionKey: KEY }, KEY)
    const reset = reduceDictationDraft(s1, { type: 'reset', baseText: s1.baseText }, KEY)
    expect(composeDictationText(reset)).toBe('原样')
  })
})
