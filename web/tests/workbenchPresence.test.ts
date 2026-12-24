import { describe, expect, test } from 'bun:test'
import { createWorkbenchPresenceReporter, type WorkbenchPresenceInput } from '../src/lib/workbenchPresence'

describe('workbench presence reporter', () => {
  test('throttles rapid updates within 500ms and flushes latest merged fields once', async () => {
    const sent: WorkbenchPresenceInput[] = []
    const reporter = createWorkbenchPresenceReporter({
      sessionId: 's1',
      send: (_sid, input) => { sent.push(input) },
    })
    reporter.update({ pane: 'deck', objectId: 'deck:s1' })
    reporter.update({ selectedIds: ['slide-2'] })
    reporter.update({ selectionText: '选中文本' })
    expect(sent).toHaveLength(1)
    await new Promise((resolve) => setTimeout(resolve, 540))
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual({ pane: 'deck', objectId: 'deck:s1', selectedIds: ['slide-2'], selectionText: '选中文本' })
    reporter.stop()
  })

  test('stop cancels pending timer and send failures are swallowed', async () => {
    let calls = 0
    const reporter = createWorkbenchPresenceReporter({
      sessionId: 's2',
      send: () => { calls += 1; throw new Error('offline') },
    })
    reporter.update({ pane: 'canvas' })
    expect(calls).toBe(1)
    reporter.update({ pane: 'deck' })
    reporter.stop()
    await new Promise((resolve) => setTimeout(resolve, 540))
    expect(calls).toBe(1)
  })
})
