/**
 * voice-live-session.cjs — 实时语音对话状态机（纯逻辑，供主进程或渲染层驱动）。
 *
 * 播报期的音量门槛只开启试听；主进程在识别并排除回声后才确认打断。
 * 防自循环：当前播放句/刚播完句与识别结果去标点后相似度 >0.75 判为回声丢弃。
 * 「停止」词：进入 paused，不再自动开麦，直到用户显式 resume/start。
 */
'use strict';

const STOP_WORD_RE = /^(停|停止|请停止|请立即停止|请立即停止播放|立即停止播放|停止播放|停止朗读|停下来|停下|别说了|暂停|暂停播放|取消播放|stop)[。！!.，,，\s]*$/i;
const DEFAULT_STOP_SET = /(停止|停下来|停下|别说了)/;
const STOP_CANONICAL = ['停止', '请停止', '请立即停止', '请立即停止播放', '立即停止播放', '停止播放', '停止朗读', '停下来', '停下', '暂停', '暂停播放', '别说了'];

function normalizeForCompare(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9一-鿿]/g, '');
}

/** 归一化 Levenshtein 相似度 + 包含率取大值。 */
function textSimilarity(a, b) {
  const s = normalizeForCompare(a);
  const t = normalizeForCompare(b);
  if (!s || !t) return 0;
  if (s === t) return 1;
  const longer = s.length >= t.length ? s : t;
  const shorter = s.length >= t.length ? t : s;
  const contain = longer.includes(shorter) ? (shorter.length >= 4 ? 1 : shorter.length / 4) : 0;
  const dp = Array.from({ length: s.length + 1 }, (_, i) => i);
  for (let i = 1; i <= t.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= s.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (t[i - 1] === s[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  const lev = 1 - dp[s.length] / Math.max(s.length, t.length);
  return Math.max(lev, contain);
}

class LiveVoiceSession {
  constructor(opts = {}) {
    this.opts = {
      bargeInMinMs: opts.bargeInMinMs ?? 300,
      bargeInDecayMs: opts.bargeInDecayMs ?? Infinity,
      echoThreshold: opts.echoThreshold ?? 0.75,
      echoWindowMs: opts.echoWindowMs ?? 1500,
      strictStopPhrase: opts.strictStopPhrase ?? true,
    };
    this.state = 'idle';
    this.bargeMs = 0;
    this.lastSpokenText = '';
    this.lastTtsEndedAt = 0;
    this.now = opts.now || (() => Date.now());
    this.emit = opts.onEvent || (() => {});
    this.startedAt = 0;
  }

  _setState(next) {
    if (this.state === next) return;
    this.state = next;
    this.emit({ type: 'state', state: next });
  }

  start() {
    this.bargeMs = 0;
    this.lastSpokenText = '';
    this.startedAt = this.now();
    this._setState('listening');
    return this.state;
  }

  stop() {
    this.bargeMs = 0;
    this._setState('idle');
  }

  pause() {
    this.bargeMs = 0;
    this._setState('paused');
  }

  resume() {
    if (this.state !== 'paused') return;
    this.bargeMs = 0;
    this._setState('listening');
  }

  /** 音量门槛只决定何时把一段音频交给识别。 */
  pushBargeInFrame(isLoud, blockMs = 20) {
    if (this.state !== 'speaking' && this.state !== 'thinking') { this.bargeMs = 0; return false; }
    this.bargeMs = isLoud ? this.bargeMs + blockMs : Math.max(0, this.bargeMs - this.opts.bargeInDecayMs);
    if (this.bargeMs >= this.opts.bargeInMinMs) {
      this.bargeMs = 0;
      return true;
    }
    return false;
  }

  confirmBargeIn() {
    if (this.state !== 'speaking' && this.state !== 'thinking') return false;
    this.bargeMs = 0;
    this.emit({ type: 'interrupt', reason: 'barge-in' });
    this._setState('listening');
    return true;
  }

  setBusy(busy) {
    if (this.state === 'paused' || this.state === 'idle') return;
    if (busy === 'speaking') this._setState('speaking');
    else if (busy === 'thinking') this._setState('thinking');
    else if (busy === 'idle') this._setState('listening');
  }

  onTtsStartedSentence(text) {
    this.lastSpokenText = text || '';
    this._setState('speaking');
  }

  onTtsAllDone() {
    this.lastTtsEndedAt = this.now();
    if (this.state === 'speaking') this._setState('listening');
  }

  isStopPhrase(text) {
    const t = String(text || '').trim();
    if (STOP_WORD_RE.test(t)) return true;
    // Whisper base 同音误识容错（如「请立集停止播放」）：仅限 ≤9 字短句、长度差 ≤1、相似度 ≥0.84，防人名/长句误停
    const n = normalizeForCompare(t);
    if (n.length >= 2 && n.length <= 9) {
      for (const phrase of STOP_CANONICAL) {
        const pn = normalizeForCompare(phrase);
        if (Math.abs(n.length - pn.length) <= 1 && textSimilarity(n, pn) >= 0.84) return true;
      }
    }
    return !this.opts.strictStopPhrase && t.length <= 10 && DEFAULT_STOP_SET.test(t);
  }

  isEcho(text) {
    if (!this.lastSpokenText) return false;
    const withinWindow = this.state === 'speaking' || (this.now() - this.lastTtsEndedAt) <= this.opts.echoWindowMs;
    if (!withinWindow) return false;
    return textSimilarity(text, this.lastSpokenText) > this.opts.echoThreshold;
  }

  /** 转写定稿回调：返回 { action: 'send'|'stop'|'ignore', text?, reason? }。 */
  onTranscript(text) {
    if (this.state === 'idle' || this.state === 'paused') return { action: 'ignore', reason: 'inactive' };
    const t = String(text || '').trim();
    if (!t) return { action: 'ignore', reason: 'empty' };

    if (this.isEcho(t)) {
      return { action: 'ignore', text: t, reason: 'echo' };
    }
    if (this.isStopPhrase(t)) {
      this.bargeMs = 0;
      this.emit({ type: 'interrupt', reason: 'stop-word' });
      this._setState('paused');
      return { action: 'stop', text: t, reason: 'stop-word' };
    }
    this.bargeMs = 0;
    this._setState('thinking');
    return { action: 'send', text: t };
  }
}

module.exports = { LiveVoiceSession, STOP_WORD_RE, normalizeForCompare, textSimilarity };
