import { describe, expect, test } from 'bun:test'

import { changePaths, chunkPaths } from '../src/components/workbench/changesModel.ts'
import type { GitFileStatus } from '../src/types/workspace.ts'

function status(partial: Partial<GitFileStatus> & { path: string }): GitFileStatus {
  return {
    index: ' ',
    worktree: 'M',
    staged: false,
    untracked: false,
    deleted: false,
    renamed: false,
    ...partial,
  }
}

describe('changesModel', () => {
  test('重命名：暂存未暂存重命名带上旧路径，已暂存重命名取消暂存也要带旧路径', () => {
    expect(changePaths(status({ path: 'new.ts', oldPath: 'old.ts', renamed: true }))).toEqual(['old.ts', 'new.ts'])
    expect(changePaths(status({ path: 'new.ts', oldPath: 'old.ts', index: 'R', staged: true, renamed: true }))).toEqual(['new.ts'])
    expect(changePaths(status({ path: 'new.ts', oldPath: 'old.ts', index: 'R', staged: true, renamed: true }), 'unstage'))
      .toEqual(['old.ts', 'new.ts'])
    expect(changePaths(status({ path: 'a.ts' }))).toEqual(['a.ts'])
    expect(changePaths(status({ path: 'same.ts', oldPath: 'same.ts' }))).toEqual(['same.ts'])
  })

  test('路径按批次切分，空列表不产生批次', () => {
    const paths = Array.from({ length: 250 }, (_, index) => `file-${index}.ts`)
    const chunks = chunkPaths(paths)
    expect(chunks.map((chunk) => chunk.length)).toEqual([100, 100, 50])
    expect(chunks.flat()).toEqual(paths)
    expect(chunkPaths([])).toEqual([])
  })
})
