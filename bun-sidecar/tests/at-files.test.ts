import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { expandAtFiles } from '../src/kernel/at-files.ts'

let root = ''
let outside = ''

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-at-'))
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-at-out-'))
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(outside, { recursive: true, force: true })
})

describe('expandAtFiles', () => {
  test('文本文件展开成 <file>，并保留 refs 区', () => {
    fs.writeFileSync(path.join(root, 'note.txt'), 'hello at file')
    const result = expandAtFiles('看看 @note.txt\n__refs__[]', root)
    expect(result.text).toContain('<file name=')
    expect(result.text).toContain('hello at file')
    expect(result.text).toContain('__refs__[]')
    expect(result.errors).toEqual([])
  })

  test('带空格路径用引号，图片进入 images', () => {
    fs.writeFileSync(path.join(root, 'space file.txt'), 'spaced')
    fs.writeFileSync(path.join(root, 'photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const result = expandAtFiles('@"space file.txt" @photo.png', root)
    expect(result.text).toContain('spaced')
    expect(result.images).toHaveLength(1)
    expect(result.images[0]?.mimeType).toBe('image/png')
    expect(result.errors).toEqual([])
  })

  test('越界路径被拒绝，只留错误标记', () => {
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'SECRET_CONTENT')
    const result = expandAtFiles(`@${path.join(outside, 'secret.txt')}`, root)
    expect(result.text).toContain('outside allowed roots')
    expect(result.text).not.toContain('SECRET_CONTENT')
    expect(result.errors.some((item) => item.includes('越界'))).toBe(true)
  })

  test('斜杠命令与邮箱不改写', () => {
    fs.writeFileSync(path.join(root, 'note.txt'), 'hello')
    expect(expandAtFiles('/goal @note.txt', root).text).toBe('/goal @note.txt')
    expect(expandAtFiles('mail me at a@note.txt', root).text).toBe('mail me at a@note.txt')
  })

  test('中文冒号后的 @ 也会展开，句末标点不进入路径', () => {
    fs.writeFileSync(path.join(root, 'note.txt'), 'hello')
    const result = expandAtFiles('看这个：@note.txt。', root)
    expect(result.text).toContain('hello')
    expect(result.text).not.toContain('note.txt。')
    expect(result.errors).toEqual([])
  })
})
