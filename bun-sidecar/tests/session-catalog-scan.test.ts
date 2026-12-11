/**
 * 目录扫描缓存：同一目录在 TTL 内只扫描一次，目录 mtime 变化或 reset 后刷新。
 */
import { beforeEach, afterEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { listSessionFiles, resetSessionCatalogCache, sessionDir } from '../src/kernel/session-catalog'

let root = ''
const prevPiDir = process.env.PI_CODING_AGENT_DIR

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-catscan-'))
  process.env.PI_CODING_AGENT_DIR = path.join(root, 'pi')
  resetSessionCatalogCache()
})

afterEach(() => {
  if (prevPiDir === undefined) delete process.env.PI_CODING_AGENT_DIR
  else process.env.PI_CODING_AGENT_DIR = prevPiDir
  resetSessionCatalogCache()
  fs.rmSync(root, { recursive: true, force: true })
})

function sessionFiles(): string[] {
  const dir = sessionDir(root)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'a.jsonl'), '{}')
  fs.writeFileSync(path.join(dir, 'b.jsonl'), '{}')
  return dir
}

describe('listSessionFiles 缓存', () => {
  test('TTL 内命中缓存：删除文件后仍返回旧清单', () => {
    const dir = sessionFiles()
    const first = listSessionFiles(dir)!
    expect(first).toHaveLength(2)

    fs.rmSync(path.join(dir, 'a.jsonl'))
    // 目录 mtime 未变、仍在 TTL 内：走缓存，不重扫
    const second = listSessionFiles(dir)!
    expect(second).toHaveLength(2)
  })

  test('reset 后立即重扫，能看到删除', () => {
    const dir = sessionFiles()
    expect(listSessionFiles(dir)).toHaveLength(2)
    fs.rmSync(path.join(dir, 'a.jsonl'))
    resetSessionCatalogCache()
    expect(listSessionFiles(dir)).toHaveLength(1)
  })

  test('新增文件在 reset 后可见，未 reset 时不可见', () => {
    const dir = sessionFiles()
    expect(listSessionFiles(dir)).toHaveLength(2)
    fs.writeFileSync(path.join(dir, 'c.jsonl'), '{}')
    expect(listSessionFiles(dir)).toHaveLength(2)
    resetSessionCatalogCache()
    expect(listSessionFiles(dir)).toHaveLength(3)
  })

  test('目录不存在时返回 null', () => {
    expect(listSessionFiles(path.join(root, 'nope'))).toBeNull()
  })
})
