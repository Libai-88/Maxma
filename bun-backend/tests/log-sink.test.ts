/**
 * log-sink：异步批量写。重点验证批量边界、行尾规范化、同步兜底不丢行。
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, test } from 'bun:test'

import { enqueueLogLine, flushLogSink, flushLogSinkSync } from '../../bun-shared/log-sink'

const dirs: string[] = []

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-log-sink-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})

describe('log-sink', () => {
  test('批量入队后 flush 落盘且保序', async () => {
    const file = path.join(makeDir(), 'logs', 'diag.log')
    for (let i = 0; i < 50; i += 1) enqueueLogLine(file, `line-${i}`)
    await flushLogSink()
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
    expect(lines).toEqual(Array.from({ length: 50 }, (_, i) => `line-${i}`))
  })

  test('超过单批上限仍能全部落盘', async () => {
    const file = path.join(makeDir(), 'diag.log')
    // MAX_BATCH_LINES=200，这里给 405 条：会触发多次即时刷
    for (let i = 0; i < 405; i += 1) enqueueLogLine(file, `row-${i}`)
    await flushLogSink()
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
    expect(lines.length).toBe(405)
    expect(lines[0]).toBe('row-0')
    expect(lines.at(-1)).toBe('row-404')
  })

  test('行尾换行被规范化，只留一个换行', async () => {
    const file = path.join(makeDir(), 'diag.log')
    enqueueLogLine(file, 'one\n')
    enqueueLogLine(file, 'two')
    await flushLogSink()
    const raw = fs.readFileSync(file, 'utf8')
    expect(raw).toBe('one\ntwo\n')
  })

  test('同步兜底 flush 不丢行', () => {
    const file = path.join(makeDir(), 'diag.log')
    for (let i = 0; i < 10; i += 1) enqueueLogLine(file, `sync-${i}`)
    flushLogSinkSync()
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
    expect(lines).toEqual(Array.from({ length: 10 }, (_, i) => `sync-${i}`))
  })

  test('空行与空路径不入队', async () => {
    const file = path.join(makeDir(), 'diag.log')
    enqueueLogLine(file, '')
    enqueueLogLine('', 'x')
    await flushLogSink()
    expect(fs.existsSync(file)).toBe(false)
  })
})
