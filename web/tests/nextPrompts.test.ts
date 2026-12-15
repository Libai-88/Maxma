import { expect, test } from 'bun:test'
import { filterNextPrompts } from '../src/lib/nextPrompts'

test('周报正文、表格和问题原文不能变成下一轮建议', () => {
  const input = ['## 进展', '| 项目 | 状态 |', '|---|---|', '完成首轮验证', '起草周报', null]
  expect(filterNextPrompts(input, '本周完成首轮验证。', '起草周报')).toEqual([])
})

test('只展示前三个不同的追问', () => {
  const input = [' 还有哪些风险？ ', '还有哪些风险', '展开第二点', '整理成邮件', '翻译成英文']
  expect(filterNextPrompts(input, '', '')).toEqual(['还有哪些风险？', '展开第二点', '整理成邮件'])
})
