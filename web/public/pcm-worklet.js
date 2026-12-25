/**
 * pcm-worklet.js — 采集 20ms 单声道 Int16 PCM 块发给主线程。
 * 核心分块逻辑参考 Opensky app/audio.js（MIT License, commit 20b21ac1b82d2a05b92a70ff3d1d26b76f81ac3a），
 * 扩展为混合多声道并透传原生 sampleRate 供主进程重采样到 16kHz。
 *
 * 注意：分块长度必须存在 this.chunkSize 里。postMessage 的 transfer 会 detach 原 ArrayBuffer，
 * 那之后 this.chunk.length 立刻变成 0，用它去重新分配会得到 0 长数组，此后再也凑不满一块、
 * 也不会抛错——采集就永久静默了（v2.8.16/v2.8.17 语音开了没反应的根因）。
 */
class MaxmaPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.chunkSize = Math.max(1, Math.round(sampleRate / 50))
    this.chunk = new Int16Array(this.chunkSize)
    this.offset = 0
  }
  process(inputs) {
    const chans = inputs[0] || []
    const len = chans[0] ? chans[0].length : 0
    for (let i = 0; i < len; i++) {
      let sum = 0
      for (let c = 0; c < chans.length; c++) sum += chans[c][i] || 0
      const sample = Math.max(-1, Math.min(1, sum / chans.length))
      this.chunk[this.offset++] = Math.round(sample * 32767)
      if (this.offset === this.chunkSize) {
        this.port.postMessage(this.chunk.buffer, [this.chunk.buffer])
        this.chunk = new Int16Array(this.chunkSize)
        this.offset = 0
      }
    }
    return true
  }
}
registerProcessor('maxma-pcm', MaxmaPcmProcessor)
