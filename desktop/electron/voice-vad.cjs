/**
 * voice-vad.cjs — 本地 PCM VAD 与 WAV 封装。
 * Room 底噪自适应算法移植自 Opensky app/speech.js（MIT License, commit 20b21ac1b82d2a05b92a70ff3d1d26b76f81ac3a）：
 * 3 秒滑动窗口排序取第 8 低能量作为底噪，阈值取 max(固定底限, min(底噪*3^2, max(4096^2, 底噪*1.7^2)))。
 */
'use strict';

const AUDIBLE_POWER = 380 ** 2;
const DEFAULTS = {
  blockMs: 20,
  roomWindowBlocks: 150,
  onsetBlocks: 5,          // 100ms 连续有声才判起音（80ms 时键盘/椅子/咳嗽可单独触发一次空段）
  pauseBlocks: 40,         // 0.8s 句尾停顿判停（实时/自动分段）
  endPauseBlocks: 40,
  thinkingBlocks: 60,      // 句中 1.2s 容忍（供手动延长）
  previewBlocks: 75,       // 1.5s 触发一次临时预览识别
  maxBlocks: 1500,         // 30s 强制切段（Whisper 窗口上限）
  prerollBlocks: 14,
  includeWave: true,
};

function power(buf, ceiling = Infinity) {
  let sum = 0;
  const count = Math.floor(buf.length / 2);
  for (let i = 0; i < count * 2; i += 2) {
    const v = buf.readInt16LE(i);
    const sq = v * v;
    sum += sq > ceiling ? ceiling : sq;
  }
  return count ? sum / count : 0;
}

/** 封装 16bit mono PCM 为 WAV Buffer（44 字节头 + 原始 PCM）。 */
function wave(data, rate = 16000) {
  const pcm = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer || data, data.byteOffset || 0, data.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(pcm.length + 36, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** 将任意采样率的 Int16 PCM 线性重采样为 16kHz。 */
function resamplePcmTo16k(pcmBuffer, srcRate = 16000) {
  if (srcRate === 16000) return pcmBuffer;
  const srcSamples = Math.floor(pcmBuffer.length / 2);
  if (srcSamples === 0) return Buffer.alloc(0);
  const ratio = srcRate / 16000;
  const outSamples = Math.max(1, Math.floor(srcSamples / ratio));
  const out = Buffer.alloc(outSamples * 2);
  for (let i = 0; i < outSamples; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = pcmBuffer.readInt16LE(idx * 2);
    const b = idx + 1 < srcSamples ? pcmBuffer.readInt16LE((idx + 1) * 2) : a;
    out.writeInt16LE(Math.round(a + (b - a) * frac), i * 2);
  }
  return out;
}

class Room {
  constructor(windowBlocks = DEFAULTS.roomWindowBlocks) {
    this.windowBlocks = windowBlocks;
    this.levels = [];
    this.floor = 0;
    this.limit = AUDIBLE_POWER;
  }

  loud(data, limitPeaks = false) {
    const level = power(data);
    this.levels.push(level);
    if (this.levels.length > this.windowBlocks) {
      this.levels.shift();
      const sorted = [...this.levels].sort((a, b) => a - b);
      this.floor = sorted[7] || 0;
      this.limit = Math.max(AUDIBLE_POWER, Math.min(this.floor * 9, Math.max(4096 ** 2, this.floor * 2.89)));
    }
    const sample = limitPeaks ? power(data, this.limit * 16) : level;
    return sample > this.limit;
  }
}

/**
 * 单句片段状态机：起音前保留 preroll 环形缓冲防吞首字；判停后吐出完整 PCM（按输入采样率给出，调用方重采样）。
 * 预览回调节流触发，若上一次预览未完成（previewInFlight）则跳过本轮。
 */
class SpeechVad {
  constructor(opts = {}) {
    this.opts = { ...DEFAULTS, ...opts };
    this.room = new Room(this.opts.roomWindowBlocks);
    this.blockBytes = Math.round((this.opts.sampleRate || 48000) * (this.opts.blockMs / 1000)) * 2;
    this.cancelled = false;
    this.resetSegment();
  }

  resetSegment() {
    this.preRoll = [];
    this.parts = [];
    this.active = false;
    this.loudCount = 0;
    this.quiet = 0;
    this.soundBlocks = 0;
    this.sincePreview = 0;
    this.hadSpeech = false;
    this.lastLoudAt = null;
  }

  push(bytes) {
    if (this.cancelled) return false;
    const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    if (data.length !== this.blockBytes) return false;
    const loud = this.room.loud(data, !this.active);
    if (loud) this.lastLoudAt = Date.now();
    if (!this.active) {
      this.preRoll.push(data);
      if (this.preRoll.length > this.opts.prerollBlocks) this.preRoll.shift();
      this.loudCount = loud ? this.loudCount + 1 : 0;
      if (this.loudCount >= this.opts.onsetBlocks) {
        this.parts = [...this.preRoll];
        this.active = true;
        this.soundBlocks = this.loudCount;
        this.quiet = 0;
        this.sincePreview = 0;
        if (this.opts.onSpeechStart) this.opts.onSpeechStart();
      }
      return true;
    }

    this.parts.push(data);
    this.loudCount = loud ? this.loudCount + 1 : 0;
    if (loud) this.soundBlocks++;
    const pause = this.pauseBlocksNow();
    const talking = loud && (this.quiet < pause || this.loudCount >= this.opts.onsetBlocks || this.quiet >= pause - this.opts.onsetBlocks);
    this.quiet = talking ? 0 : this.quiet + 1;
    if (talking) {
      this.sincePreview++;
      if (this.opts.onPreview && this.sincePreview >= this.opts.previewBlocks && this.parts.length >= 20) {
        this.sincePreview = 0;
        this.opts.onPreview(this.buildWav());
      }
    }
    if ((!talking && this.quiet >= pause) || this.parts.length >= this.opts.maxBlocks) {
      this.finish('vad');
    }
    return true;
  }

  /**
   * 这一拍生效的判停窗（块数）。`opts.pauseBlocksFn(vad)` 可以按句中形态动态给
   * （例如流式引擎下短句用更短的窗），缺失或非法时退回固定 `opts.pauseBlocks`。
   */
  pauseBlocksNow() {
    const fn = this.opts.pauseBlocksFn;
    if (typeof fn === 'function') {
      const v = Number(fn(this));
      if (Number.isFinite(v) && v > 0) return v;
    }
    return this.opts.pauseBlocks;
  }

  buildWav() {
    const srcRate = this.opts.sampleRate || 48000;
    const merged = Buffer.concat(this.parts);
    return wave(resamplePcmTo16k(merged, srcRate), 16000);
  }

  finish(reason = 'manual') {
    if (this.cancelled || !this.active) return null;
    const minBlocks = Math.max(6, Math.round(120 / this.opts.blockMs));
    const durationMs = this.parts.length * this.opts.blockMs;
    const meaningful = this.soundBlocks >= Math.max(3, this.opts.onsetBlocks) && this.parts.length >= minBlocks;
    const wav = meaningful && this.opts.includeWave ? this.buildWav() : null;
    const pauseMs = this.lastLoudAt !== null ? Math.max(0, Date.now() - this.lastLoudAt) : null;
    const result = { wav, durationMs, reason, meaningful, pauseMs };
    this.resetSegment();
    if (meaningful && this.opts.onUtterance) this.opts.onUtterance(result);
    if (!meaningful) this.opts.onDiscard?.();
    return meaningful ? result : null;
  }

  cancel() {
    this.cancelled = true;
    this.resetSegment();
  }
}

module.exports = { AUDIBLE_POWER, DEFAULTS, Room, SpeechVad, power, resamplePcmTo16k, wave };
