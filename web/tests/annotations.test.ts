import { describe, expect, test } from 'bun:test'

import {
  annotationToContextItem,
  appendAnnotationMessage,
  createAnnotation,
  markAnnotationsForFileChange,
  normalizeAnnotation,
  type WorkbenchAnnotation,
} from '../src/context/annotations.ts'
import { contextItemBody, contextItemToRef } from '../src/context/contextItems.ts'
import { parseDiffLines } from '../src/components/workbench/changesModel.ts'
import { useAnnotationStore } from '../src/stores/annotations.ts'
import { annotationReplyMeta } from '../src/hooks/chat/annotationReplyMeta.ts'

function officeAnnotation(comment: string, fileHash = 'hash-a'): WorkbenchAnnotation {
  return createAnnotation({
    id: `ann_${comment}`,
    sessionId: 's1',
    target: {
      surface: 'office',
      label: 'report.docx · 选区',
      path: 'reports/report.docx',
      format: 'docx',
      rootId: 'root1',
      fileHash,
      quote: '第三季度收入增长',
      meta: { 文件版本: fileHash },
    },
    comment,
    now: 1000,
  })!
}

describe('工作台批注模型', () => {
  test('创建批注同时生成用户消息；相同选区不同评论不会产生相同上下文条目', () => {
    const a = officeAnnotation('改成更简洁的结论')
    const b = officeAnnotation('补充数据来源')
    expect(a.messages).toHaveLength(1)
    expect(a.messages[0]?.role).toBe('user')
    const ctxA = annotationToContextItem(a)!
    const ctxB = annotationToContextItem(b)!
    expect(ctxA.kind).toBe('workbench-annotation')
    expect(ctxA.id).not.toBe(ctxB.id)
    expect(contextItemBody(ctxA)).toContain('用户批注：改成更简洁的结论')
    expect(contextItemBody(ctxB)).toContain('用户批注：补充数据来源')
    expect(contextItemToRef(ctxA)).toMatchObject({ type: 'context', kind: 'workbench-annotation' })
  })

  test('文件版本变化只把旧版本批注标成需核对，不误伤已解决或其他文件', () => {
    const old = officeAnnotation('改一下', 'hash-a')
    const resolved: WorkbenchAnnotation = { ...officeAnnotation('已处理', 'hash-a'), status: 'resolved' }
    const other: WorkbenchAnnotation = {
      ...officeAnnotation('另一个文件', 'hash-a'),
      target: { ...officeAnnotation('另一个文件', 'hash-a').target, path: 'reports/other.docx' },
    }
    const next = markAnnotationsForFileChange([old, resolved, other], 'reports/report.docx', 'hash-b', 2000)
    expect(next[0]?.status).toBe('review')
    expect(next[0]?.updatedAt).toBe(2000)
    expect(next[1]?.status).toBe('resolved')
    expect(next[2]?.status).toBe('queued')
  })

  test('AI 回复追加到批注线程，归一化能保留回复与元数据并裁剪异常输入', () => {
    const annotation = appendAnnotationMessage(
      officeAnnotation('改一下'),
      { role: 'assistant', content: '已修改该段并保留其余格式。', meta: { tools: ['edit_office_file'], files: ['reports/report.docx'] } },
      3000,
    )
    const restored = normalizeAnnotation(JSON.parse(JSON.stringify(annotation)), 's1')!
    expect(restored.messages).toHaveLength(2)
    expect(restored.messages[1]?.role).toBe('assistant')
    expect(restored.messages[1]?.content).toContain('已修改该段')
    expect(restored.messages[1]?.meta).toEqual({ tools: ['edit_office_file'], files: ['reports/report.docx'] })
    expect(normalizeAnnotation({ target: { surface: 'pdf', label: 'x', quote: 'y' }, comment: '   ' }, 's1')).toBeNull()

    const context = annotationToContextItem(restored)!
    expect(context.text).toContain('AI 回复记录')
    expect(context.text).toContain('已修改该段并保留其余格式')
  })
})

describe('批注状态仓库', () => {
  test('重新绑定选区更新目标并恢复待发送，保留已有评论', () => {
    useAnnotationStore.setState({ bySession: {}, pendingReply: {} })
    const store = useAnnotationStore.getState()
    const created = store.addAnnotation('s-rebind', {
      surface: 'office',
      label: 'report.docx · 第 1 段',
      path: 'reports/report.docx',
      quote: '旧选区',
    }, '保留这条评论')!
    store.setAnnotationStatus('s-rebind', created.id, 'sent')
    const rebound = useAnnotationStore.getState().rebindAnnotation('s-rebind', created.id, {
      surface: 'office',
      label: 'report.docx · 第 3 段',
      path: 'reports/report.docx',
      quote: '新选区',
      meta: { 段落: '第 3 段' },
    })
    expect(rebound?.status).toBe('queued')
    expect(rebound?.comment).toBe('保留这条评论')
    const saved = useAnnotationStore.getState().bySession['s-rebind']?.[0]
    expect(saved?.target.quote).toBe('新选区')
    expect(saved?.target.meta?.['段落']).toBe('第 3 段')
  })
})

describe('批注回复工具摘要', () => {
  test('提取工具名与修改文件，忽略非工具事件和坏参数', () => {
    const events = [
      { kind: 'thinking', tokens: '', done: true, becameAnswer: false, startedAt: 1 },
      { kind: 'tool', name: 'edit_office_file', input: '{"path":"reports/report.docx"}', output: null, elapsed: 1, status: 'done' },
      { kind: 'tool', name: 'edit_office_file', input: '{"path":"reports/report.docx"}', output: null, elapsed: 1, status: 'done' },
      { kind: 'tool', name: 'read_office_file', input: 'not-json', output: null, elapsed: 1, status: 'done' },
    ] as never
    const meta = annotationReplyMeta(events)
    expect(meta?.tools).toEqual(['edit_office_file', 'read_office_file'])
    expect(meta?.files).toEqual(['reports/report.docx'])
  })
})

describe('diff 行定位', () => {
  test('hunk 头恢复新旧行号并区分新增/删除/上下文', () => {
    const lines = parseDiffLines('@@ -10,3 +10,4 @@\n context\n-old\n+new\n+extra')
    expect(lines[1]).toMatchObject({ kind: 'context', oldLine: 10, newLine: 10 })
    expect(lines[2]).toMatchObject({ kind: 'del', oldLine: 11 })
    expect(lines[3]).toMatchObject({ kind: 'add', newLine: 11 })
    expect(lines[4]).toMatchObject({ kind: 'add', newLine: 12 })
  })
})
