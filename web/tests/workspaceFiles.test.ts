import { describe, expect, test } from 'bun:test'

import {
  disposePreview,
  isBinaryMessage,
  isConflictMessage,
  joinAbsolute,
  textPreviewOf,
} from '../src/components/workbench/workspaceFiles.ts'

describe('工作区文件纯函数', () => {
  test('joinAbsolute 跟随根目录的分隔符风格，不产生双斜杠', () => {
    expect(joinAbsolute('C:\\work', 'src/main.ts')).toBe('C:\\work\\src\\main.ts')
    expect(joinAbsolute('C:\\work\\', 'src/main.ts')).toBe('C:\\work\\src\\main.ts')
    expect(joinAbsolute('/home/me/proj', 'src/main.ts')).toBe('/home/me/proj/src/main.ts')
    expect(joinAbsolute('/home/me/proj/', 'a/b/c.txt')).toBe('/home/me/proj/a/b/c.txt')
    // 空相对路径就是根目录本身（调用方用它打开根）
    expect(joinAbsolute('/home/me', '')).toBe('/home/me')
  })

  test('joinAbsolute 处理 Windows 盘符反斜杠与相对路径里的正斜杠混用', () => {
    expect(joinAbsolute('D:\\Maxma', 'web/src/index.tsx')).toBe('D:\\Maxma\\web\\src\\index.tsx')
    expect(joinAbsolute('D:\\Maxma\\', 'web/src/index.tsx')).toBe('D:\\Maxma\\web\\src\\index.tsx')
  })

  test('textPreviewOf 按扩展名区分 markdown 与纯文本，两者都带 hash', () => {
    expect(textPreviewOf('README.md', '# hi', 'abc')).toEqual({ kind: 'markdown', content: '# hi', hash: 'abc' })
    expect(textPreviewOf('NOTES.MARKDOWN', 'x', 'h')).toEqual({ kind: 'markdown', content: 'x', hash: 'h' })
    expect(textPreviewOf('main.ts', 'const a = 1', 'h2')).toEqual({ kind: 'text', content: 'const a = 1', hash: 'h2' })
    // 没有扩展名 / 只有点 / 大写扩展名都要落回 text，不能误判成 markdown
    expect(textPreviewOf('LICENSE', 'text', 'h').kind).toBe('text')
    expect(textPreviewOf('.gitignore', 'node_modules', 'h').kind).toBe('text')
    expect(textPreviewOf('weird.', 'x', 'h').kind).toBe('text')
  })

  test('isConflictMessage 认后端 409、FILE_CONFLICT 与中文提示三种形状', () => {
    expect(isConflictMessage('文件已被外部修改，请先重新加载')).toBe(true)
    expect(isConflictMessage('HTTP 409 Conflict')).toBe(true)
    expect(isConflictMessage('FILE_CONFLICT')).toBe(true)
    expect(isConflictMessage('network down')).toBe(false)
    expect(isConflictMessage('')).toBe(false)
  })

  test('isBinaryMessage 只认二进制相关字样', () => {
    expect(isBinaryMessage('该文件是二进制文件，无法预览')).toBe(true)
    expect(isBinaryMessage('BINARY: unsupported')).toBe(true)
    expect(isBinaryMessage('timeout')).toBe(false)
  })

  test('disposePreview 只对 blob 类预览释放 URL，文本/错误预览不碰 URL', () => {
    const revoked: string[] = []
    const original = URL.revokeObjectURL
    URL.revokeObjectURL = ((url: string) => { revoked.push(url) }) as typeof URL.revokeObjectURL
    try {
      disposePreview({ kind: 'image', url: 'blob:a', size: 1, mime: 'image/png' })
      disposePreview({ kind: 'pdf', url: 'blob:b', blob: new Blob([]), size: 2 })
      disposePreview({ kind: 'text', content: 'x', hash: 'h' })
      disposePreview({ kind: 'error', message: 'boom' })
      disposePreview(undefined)
    } finally {
      URL.revokeObjectURL = original
    }
    expect(revoked).toEqual(['blob:a', 'blob:b'])
  })
})
