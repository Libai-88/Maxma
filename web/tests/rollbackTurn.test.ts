import { describe, expect, test } from 'bun:test'
import * as fs from 'node:fs'
import * as path from 'node:path'

describe('rollbackTurn 纯逻辑约束（体量拆分后源完整性）', () => {
  test('ChatView.tsx 体量保持 ≤800 行且回退入口走统一 helper', () => {
    const chatView = fs.readFileSync(path.join(import.meta.dir, '..', 'src', 'views', 'ChatView.tsx'), 'utf8')
    expect(chatView.replace(/\r?\n$/, '').split(/\r?\n/).length).toBeLessThanOrEqual(800)
    expect(chatView).toContain('runRollbackBeforeTurn')
    const helper = fs.readFileSync(path.join(import.meta.dir, '..', 'src', 'lib', 'rollbackTurn.ts'), 'utf8')
    expect(helper).toContain('只回退对话记录，不回滚已写入磁盘的文件')
    expect(helper).toContain('api.undoMessages')
  })
})
