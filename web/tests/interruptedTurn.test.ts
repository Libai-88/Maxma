/**
 * web/tests/interruptedTurn.test.ts — 断线中断时这一轮显示什么。
 *
 * 真机复现（2026-12-10，本地假模型逐字流式，2.5 秒时掐断 WS）：
 * 界面上只剩「（连接中断，回复未完成）」，已经流出来的半句话消失——
 * 因为流式答案在 done 之前只存在于 thinking block 的 tokens 里，
 * 而中断处理只看 turn.finalAnswer。
 */

import { describe, expect, test } from 'bun:test'

import { interruptedFinalAnswer } from '../src/hooks/chatTurns'
import type { ChatTurn } from '../src/types'

function turnWith(events: unknown[]): ChatTurn {
  return { id: 't1', userMessage: 'hi', events, finalAnswer: null } as unknown as ChatTurn
}

const answerBlock = (tokens: string) => ({ kind: 'thinking', tokens, done: false, becameAnswer: true })

describe('interruptedFinalAnswer', () => {
  test('保留已流出的答案，并在后面标注中断', () => {
    const text = interruptedFinalAnswer(turnWith([answerBlock('这是本地假模型逐字'), answerBlock('输出的内容')]))
    expect(text.startsWith('这是本地假模型逐字输出的内容')).toBe(true)
    expect(text).toContain('（连接中断，回复未完成）')
  })

  test('一个字都没出来时只给中断说明，不留空行噪音', () => {
    expect(interruptedFinalAnswer(turnWith([answerBlock('   ')]))).toBe('（连接中断，回复未完成）')
  })

  test('思考块（becameAnswer=false）不会混进答案', () => {
    const text = interruptedFinalAnswer(turnWith([
      { kind: 'thinking', tokens: '内部推理过程', done: false, becameAnswer: false },
      answerBlock('正式回答'),
    ]))
    expect(text).toContain('正式回答')
    expect(text).not.toContain('内部推理过程')
  })

  test('把答案块标成 done，历史里不再转圈', () => {
    const block = answerBlock('半句话')
    interruptedFinalAnswer(turnWith([block]))
    expect((block as { done: boolean }).done).toBe(true)
  })

  test('没有事件也不炸', () => {
    expect(interruptedFinalAnswer(turnWith([]))).toBe('（连接中断，回复未完成）')
  })
})
