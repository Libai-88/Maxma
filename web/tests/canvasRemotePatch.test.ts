/**
 * web/tests/canvasRemotePatch.test.ts — 画布内容跨窗口同步。
 *
 * 真机（2026-12-10，两个窗口同一会话）：窗口 A 执行 canvas_apply 后，窗口 B 的画布
 * 一直停在旧画面（画布状态是各窗口自己的 React/Konva 实例，改动没有任何广播）。
 * 现在执行窗口的回执里本来就有整张项目，后端据此广播 canvas_project_patch，
 * 非执行窗口只应用、不回执、不入历史。
 */

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const bridge = readFileSync(new URL('../src/components/workbench/design/designCanvasAgentBridge.ts', import.meta.url), 'utf8')
const conn = readFileSync(new URL('../src/hooks/chat/sessionConnection.ts', import.meta.url), 'utf8')
const backend = readFileSync(new URL('../../bun-backend/src/routes/chat/client-messages.ts', import.meta.url), 'utf8')
const pane = readFileSync(new URL('../src/components/workbench/design/DesignCanvasPane.tsx', import.meta.url), 'utf8')

describe('canvas_project_patch', () => {
  test('前端按 raw type 接收并应用（不进聊天事件流）', () => {
    expect(conn).toContain("rawType === 'canvas_project_patch'")
    expect(conn).toContain('applyRemoteCanvasPatch(sid, payload)')

  })

  test('执行窗口自己不再套一遍（按 request_id 判定）', () => {
    expect(bridge).toContain('if (requestId && handledHere(requestId))')
  })

  test('远端改动不入撤销历史（否则两个窗口的撤销栈会错位）', () => {
    expect(bridge).toContain('controller.commitProject(() => candidate, { history: false })')
  })

  test('形状校验：artboard + elements 数组才认', () => {
    expect(bridge).toContain('if (!candidate.artboard || !Array.isArray(candidate.elements))')
  })

  test('后端只广播被接受的回执，且带 512KB 上限', () => {
    expect(backend).toContain('validCanvasProject')
    expect(backend).toContain('512 * 1024')
    expect(backend).toContain('type: "canvas_project_patch"')
  })

  test('控制器透传 commit 选项，远端补丁带基线版本避免覆盖本地并发编辑', () => {
    expect(pane).toContain('canvasRef.current.commitProject(recipe, options)')
    expect(bridge).toContain('baseUpdatedAt')
    expect(bridge).toContain('base_updated_at')
    expect(bridge).toContain('local project diverged')
    expect(backend).toContain('base_updated_at')
  })
})
