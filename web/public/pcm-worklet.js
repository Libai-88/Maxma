/**
 * pcm-worklet.js — 采集 20ms 单声道 Int16 PCM 块发给主线程。
 * 核心分块逻辑参考 Opensky app/audio.js（MIT License，commit 20b21ac1b82d2a05b92a70ff3d1d26b76f81ac3a），
 * 扩展为混合多声道并透传原生 sampleRate 供主进程重采样到 16kHz。
 */
class MaxmaPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.chunk = new Int16Array(Math.max(1, Math.round(sampleRate / 50)))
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
      if (this.offset === this.chunk.length) {
        this.port.postMessage(this.chunk.buffer, [this.chunk.buffer])
        this.chunk = new Int16Array(this.chunk.length)
        this.offset = 0
      }
    }
    return true
  }
}
registerProcessor('maxma-pcm', MaxmaPcmProcessor)
