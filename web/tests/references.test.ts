import { describe, expect, test } from 'bun:test'

import { buildFlatMessage, stripAtFileMarkers, stripInjectedContext, type ImageRef } from '../src/utils/references.ts'

const image: ImageRef = {
  type: 'image',
  label: 'photo.png',
  path: 'D:/Maxma/uploads/photo.png',
  preview: 'blob:preview',
}

describe('buildFlatMessage', () => {
  test('只贴图时不把时间戳当成正文', () => {
    const sent = buildFlatMessage('', '（2026-12-14 Mon 12:00）', [image])
    expect(sent).not.toContain('2026-12-14')
    expect(sent).toContain('__refs__')
    expect(sent).toContain('photo.png')
  })

  test('既无正文也无 refs 时返回空串', () => {
    expect(buildFlatMessage('  ', '（2026-12-14 Mon 12:00）', [])).toBe('')
  })

  test('有正文时保留原有时间戳行为', () => {
    const sent = buildFlatMessage('你好', '（2026-12-14 Mon 12:00）', [])
    expect(sent).toBe('你好（2026-12-14 Mon 12:00）')
  })
})

describe('stripAtFileMarkers', () => {
  test('历史里的 <file> 正文还原成 @路径', () => {
    const text = '看这个：<file name="D:\\Maxma\\a.txt">\nSECRET\n</file>\n'
    expect(stripAtFileMarkers(text)).toBe('看这个：@D:\\Maxma\\a.txt')
  })

  test('带空格路径加引号，展开失败保留原因', () => {
    expect(stripAtFileMarkers('<file name="D:\\a b.txt">\nx\n</file>')).toBe('@"D:\\a b.txt"')
    expect(stripAtFileMarkers('<file name="D:\\no.txt" error="file not found"></file>')).toContain('未展开：file not found')
  })

  test('普通文本不受影响', () => {
    expect(stripAtFileMarkers('你好')).toBe('你好')
  })
})

describe('stripInjectedContext', () => {
  test('切掉后端追加的行为偏好，只留用户原话', () => {
    const text = '看图\n\n[Maxma 行为偏好：仅以下与本次请求相关的长期偏好适用]\n- 以后按用户偏好执行：先给方案'
    expect(stripInjectedContext(text)).toBe('看图')
  })

  test('没有注入头时原样返回', () => {
    expect(stripInjectedContext('你好')).toBe('你好')
  })
})
