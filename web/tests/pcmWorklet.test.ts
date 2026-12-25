/**
 * pcm-worklet 采集分块回归测试。
 *
 * 这里的关键不是"数学对不对"，而是"transfer 之后能不能继续产出"：
 * 真实 AudioWorklet 环境下 postMessage(buffer, [buffer]) 会把原 ArrayBuffer detach，
 * 原 view 的 length 立刻变 0。历史上正是回读 this.chunk.length 做重新分配，
 * 导致只能交出第一块 20ms 音频，此后永久静默且不报错（语音开了没反应）。
 */
import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

interface FakePort {
  posted: ArrayBuffer[]
}

function loadProcessor(sampleRateValue = 48000) {
  const src = fs.readFileSync(path.resolve(import.meta.dir, '../public/pcm-worklet.js'), 'utf8')
  let registered: { name: string; cls: any } | null = null

  class BaseProcessor {
    port: FakePort = {
      posted: [],
      postMessage(this: FakePort, msg: ArrayBuffer, transfer?: ArrayBuffer[]) {
        // 用真实 transfer 语义，确保 detach 行为与浏览器一致
        const moved = structuredClone(msg, { transfer: transfer ?? [] })
        this.posted.push(moved)
      },
    } as unknown as FakePort
  }

  const sandbox = {
    AudioWorkletProcessor: BaseProcessor,
    sampleRate: sampleRateValue,
    registerProcessor: (name: string, cls: any) => { registered = { name, cls } },
    structuredClone,
  }
  vm.runInNewContext(src, sandbox)
  if (!registered) throw new Error('pcm-worklet 没有注册 processor')
  return registered as { name: string; cls: any }
}

function feed(processor: any, samples: number, sampleRate = 48000) {
  const quantum = 128
  for (let done = 0; done < samples; done += quantum) {
    const block = new Float32Array(quantum)
    for (let k = 0; k < quantum; k++) {
      block[k] = Math.sin((2 * Math.PI * 440 * (done + k)) / sampleRate) * 0.3
    }
    processor.process([[block]])
  }
}

describe('pcm-worklet 采集分块', () => {
  it('注册名为 maxma-pcm', () => {
    expect(loadProcessor().name).toBe('maxma-pcm')
  })

  it('每 20ms 交一块，且 transfer 之后还能继续产出（回归：只能出第一块）', () => {
    const { cls } = loadProcessor()
    const processor = new cls()
    const port = processor.port as FakePort

    feed(processor, 960)
    expect(port.posted.length).toBe(1)
    expect(port.posted[0].byteLength).toBe(1920)

    feed(processor, 960)
    expect(port.posted.length).toBe(2)

    feed(processor, 960 * 5)
    expect(port.posted.length).toBe(7)
    for (const buf of port.posted) expect(buf.byteLength).toBe(1920)
  })

  it('后续块里仍有真实采样（不是全零静音）', () => {
    const { cls } = loadProcessor()
    const processor = new cls()
    feed(processor, 960 * 4)
    const last = new Int16Array((processor.port as FakePort).posted.at(-1)!)
    expect(last.length).toBe(960)
    expect(last.some((v) => v !== 0)).toBe(true)
  })

  it('块长跟随 sampleRate（48k→960 样本，16k→320 样本）', () => {
    for (const [rate, expected] of [[48000, 960], [16000, 320], [96000, 1920]] as const) {
      const { cls } = loadProcessor(rate)
      const processor = new cls()
      feed(processor, expected, rate)
      expect((processor.port as FakePort).posted[0].byteLength).toBe(expected * 2)
    }
  })

  it('输入为空（静音轨道）时不产出、不抛错', () => {
    const { cls } = loadProcessor()
    const processor = new cls()
    expect(() => processor.process([[]])).not.toThrow()
    expect((processor.port as FakePort).posted.length).toBe(0)
  })
})
