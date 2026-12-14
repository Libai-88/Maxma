import { describe, expect, test } from 'bun:test'

import { filterSessions, formatSessionWhen, sessionTitle, sessionWhen, tabLabel } from '../src/lib/sessionMeta.ts'

describe('会话标题口径', () => {
  test('用户设的名字最靠前', () => {
    expect(sessionTitle({ session_id: 'a1b2c3d4e5', name: '排版与空态的收口', preview: '首条消息', message_count: 6 }))
      .toBe('排版与空态的收口')
  })

  test('没名字时用内置名，再退首条消息', () => {
    expect(sessionTitle({ session_id: 'a1b2c3d4e5', const_name: '普通回复', message_count: 4 })).toBe('普通回复')
    expect(sessionTitle({ session_id: 'a1b2c3d4e5', preview: '请简要回顾当前对话：进展…', message_count: 4 }))
      .toBe('请简要回顾当前对话：进展…')
  })

  test('首条消息压成一行，空名字/空白不算数', () => {
    expect(sessionTitle({ session_id: 'a1b2c3d4e5', name: '   ', preview: '第一行\n第二行', message_count: 2 }))
      .toBe('第一行 第二行')
  })

  test('没聊过叫新会话，聊过却没名字才退回 id', () => {
    expect(sessionTitle({ session_id: 'a1b2c3d4e5', message_count: 0 })).toBe('新会话')
    expect(sessionTitle({ session_id: 'a1b2c3d4e5', message_count: 5 })).toBe('会话 a1b2c3d4')
    expect(sessionTitle(null)).toBe('新会话')
  })

  test('三个界面拿到同一句话', () => {
    const session = { session_id: 'new-session-id', message_count: 0, name: '' }
    expect(sessionTitle(session)).toBe('新会话')
  })

  test('@file 展开后的预览不把文件正文带进标题', () => {
    expect(sessionTitle({
      session_id: 'a1b2c3d4e5',
      preview: '看这个：<file name="D:\\Maxma\\a.txt">\nSECRET\n</file>\n',
      message_count: 1,
    })).toBe('看这个：@D:\\Maxma\\a.txt')
  })

  test('pi 自动会话名里的 <file> 也还原成 @路径', () => {
    expect(sessionTitle({
      session_id: 'a1b2c3d4e5',
      name: '文件里写了什么？<file name="D:\\Maxma\\a.txt">',
      message_count: 1,
    })).toBe('文件里写了什么？@D:\\Maxma\\a.txt')
  })

  test('会话名里的行为偏好注入被切掉', () => {
    expect(sessionTitle({
      session_id: 'a1b2c3d4e5',
      name: '看图\n\n[Maxma 行为偏好：仅以下与本次请求相关的长期偏好适用]\n- 以后按用户偏好执行',
      message_count: 1,
    })).toBe('看图')
  })
})

describe('标签短标题', () => {
  test('首句保留问号，比整句更好认', () => {
    expect(tabLabel({ session_id: 's1', preview: '文件里写了什么？只回答标记本身，不要调用工具：' }))
      .toBe('文件里写了什么？')
  })

  test('超长句子截到 14 字并去掉末尾标点', () => {
    expect(tabLabel({ session_id: 's1', preview: '收到图片请只回复 OK，不要描述图片内容。' }))
      .toBe('收到图片请只回复 OK，不要…')
  })

  test('截断处是空格时不留下悬空空白', () => {
    expect(tabLabel({ session_id: 's1', preview: 'Summarize the diff, then list the risks' }))
      .toBe('Summarize the…')
  })

  test('短标题原样返回，新会话/id 兜底也走同一口径', () => {
    expect(tabLabel({ session_id: 's1', name: '排版与空态的收口', message_count: 6 })).toBe('排版与空态的收口')
    expect(tabLabel({ session_id: 's1', message_count: 0 })).toBe('新会话')
    expect(tabLabel({ session_id: 'a1b2c3d4e5', message_count: 5 })).toBe('会话 a1b2c3d4')
  })

  test('正好 14 字不补省略号', () => {
    const fourteen = '一二三四五六七八九十一二三四'
    expect(fourteen.length).toBe(14)
    expect(tabLabel({ session_id: 's1', name: fourteen })).toBe(fourteen)
  })
})

describe('会话搜索', () => {
  const sessions = [
    { session_id: '01a1d0839832', name: '', preview: '请简要回顾当前对话：进展…', message_count: 4 },
    { session_id: '01a1d0839999', name: 'TWO 调试', preview: '画布导出', message_count: 9 },
    { session_id: 'zz', name: '', const_name: '普通回复', message_count: 3 },
  ]

  test('空查询原样返回', () => {
    expect(filterSessions(sessions, '  ')).toEqual(sessions)
  })

  test('名字、预览、id 都能命中，且忽略大小写', () => {
    expect(filterSessions(sessions, 'two').map((s) => s.session_id)).toEqual(['01a1d0839999'])
    expect(filterSessions(sessions, '回顾').map((s) => s.session_id)).toEqual(['01a1d0839832'])
    expect(filterSessions(sessions, '01a1d08').map((s) => s.session_id)).toEqual(['01a1d0839832', '01a1d0839999'])
  })

  test('没命中就是空列表，不是原列表', () => {
    expect(filterSessions(sessions, '不存在')).toEqual([])
  })
})

describe('会话时间', () => {
  const now = new Date(2026, 10, 29, 14, 0, 0).getTime()

  test('刚发生说刚刚，一小时内说分钟', () => {
    expect(formatSessionWhen(now - 20_000, now)).toBe('刚刚')
    expect(formatSessionWhen(now - 12 * 60_000, now)).toBe('12 分钟前')
  })

  test('当天说小时，昨天说昨天', () => {
    expect(formatSessionWhen(now - 3 * 3_600_000, now)).toBe('3 小时前')
    expect(formatSessionWhen(new Date(2026, 10, 28, 22, 0, 0).getTime(), now)).toBe('昨天')
  })

  test('更早给日期，跨年补年份', () => {
    expect(formatSessionWhen(new Date(2026, 10, 12, 21, 44, 0).getTime(), now)).toBe('11-12')
    expect(formatSessionWhen(new Date(2025, 11, 14, 9, 0, 0).getTime(), now)).toBe('2025-12-14')
  })

  test('没有时间就不占位', () => {
    expect(formatSessionWhen(undefined, now)).toBe('')
    expect(formatSessionWhen(0, now)).toBe('')
    expect(formatSessionWhen(Number.NaN, now)).toBe('')
  })

  test('优先最近活动，其次创建时间（ISO 也能读）', () => {
    expect(sessionWhen({ last_active: 1000, created_at: '2026-11-12T22:48:00' })).toBe(1000)
    expect(sessionWhen({ created_at: '2026-11-12T22:48:00' })).toBe(Date.parse('2026-11-12T22:48:00'))
    expect(sessionWhen({ created_at: 'not-a-date' })).toBeNull()
  })
})
