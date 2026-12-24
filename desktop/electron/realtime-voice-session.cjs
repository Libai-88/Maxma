/**
 * realtime-voice-session.cjs — 极速云语音会话编排（仅在用户显式开启且勾数据边界后才由 voice-service 调用）。
 * 组合：RealtimeVoiceGateway + 本地 desktop-agent-server 工具执行桥 + TTS helper 24k PCM 流式播放器 + 本地审计日志 + 出错自动回退通知。
 * 审计日志写 `<data>/logs/realtime-voice-api-audit.jsonl`（本地文件，不含 API Key）。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { RealtimeVoiceGateway, createDesktopAgentExecutor } = require('./realtime-voice-gateway.cjs');
const { resamplePcmTo16k } = require('./voice-vad.cjs');

class CloudAudioStreamPlayer {
  constructor(helperClient, logger = console) {
    this.helper = helperClient;
    this.logger = logger;
    this.gen = 0;
    this.activeStreamId = null;
    this.chain = Promise.resolve();
    this.sampleRate = 24000;
  }

  push(pcmBuf, sampleRate) {
    if (!this.helper || !pcmBuf?.length) return;
    const myGen = this.gen;
    if (!this.activeStreamId) {
      const sid = `cloud-${Date.now().toString(36)}-${this.gen}`;
      this.activeStreamId = sid;
      this.chain = this.chain.then(() => {
        if (myGen !== this.gen || this.helper.destroyed) return;
        return this.helper.request('speak-pcm-start', { streamId: sid, tag: sid, sampleRate: sampleRate || 24000, channels: 1, bits: 16 }, 4000);
      }).catch(() => {});
    }
    const sid = this.activeStreamId;
    for (let off = 0; off < pcmBuf.length; off += 8192) {
      const slice = Buffer.from(pcmBuf.subarray(off, Math.min(pcmBuf.length, off + 8192)));
      this.chain = this.chain.then(() => {
        if (myGen !== this.gen) return;
        return this.helper.request('speak-pcm-chunk', { streamId: sid, dataBase64: slice.toString('base64') }, 4000);
      }).catch(() => {});
    }
  }

  end() {
    const sid = this.activeStreamId;
    if (!sid) return;
    this.activeStreamId = null;
    const myGen = this.gen;
    this.chain = this.chain.then(() => {
      if (myGen !== this.gen) return;
      return this.helper.request('speak-pcm-end', { streamId: sid }, 3000);
    }).catch(() => {});
  }

  stopAll() {
    this.gen++;
    this.activeStreamId = null;
    if (this.helper) this.helper.request('stop-speak', {}, 1500).catch(() => {});
  }
}

function appendAudit(logFile, entry) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    try { if (fs.statSync(logFile).size > 4 * 1024 * 1024) fs.renameSync(logFile, `${logFile}.1`); } catch { }
    const clean = { ...entry, at: new Date().toISOString() };
    if (clean.apiKey) delete clean.apiKey;
    fs.appendFileSync(logFile, JSON.stringify(clean) + '\n', 'utf8');
  } catch { }
}

function createRealtimeVoiceSessionRunner({ cfg, dataDir, ttsHelper, logger = console, onFallback, onNotice, wsFactory, fetchImpl }) {
  const auditFile = path.join(dataDir || process.cwd(), 'logs', 'realtime-voice-api-audit.jsonl');
  const player = new CloudAudioStreamPlayer(ttsHelper, logger);
  const executor = createDesktopAgentExecutor({ dataDir, fetchImpl: fetchImpl || fetch });
  let gateway = null;
  let started = false;
  let disposed = false;
  let failedOver = false;

  function failover(reason) {
    if (failedOver || disposed) return;
    failedOver = true;
    try { gateway?.close(); } catch { }
    gateway = null;
    player.stopAll();
    appendAudit(auditFile, { type: 'fallback', reason });
    onFallback?.(reason);
  }

  const runner = {
    isReady: () => Boolean(gateway && gateway.ready && !failedOver && !disposed),
    async start() {
      gateway = new RealtimeVoiceGateway({
        wsFactory: wsFactory || undefined,
        logger,
        onAudioDelta: (buf, sr) => player.push(buf, sr),
        onAudioDone: () => player.end(),
        onInterruptAudio: () => player.stopAll(),
        onUserTranscript: (text) => {
          appendAudit(auditFile, { type: 'user_transcript', text });
          onNotice?.({ kind: 'realtime-user-transcript', text });
        },
        onAssistantTranscript: (text) => {
          appendAudit(auditFile, { type: 'assistant_transcript', text });
          onNotice?.({ kind: 'realtime-assistant-transcript', text });
        },
        onToolCall: async ({ callId, name, args }) => {
          appendAudit(auditFile, { type: 'tool_call', callId, name });
          const out = await executor({ callId, name, args });
          appendAudit(auditFile, { type: 'tool_result', callId, ok: !String(out).includes('"ok":false') });
          return out;
        },
        onError: (e) => {
          appendAudit(auditFile, { type: 'gateway_error', code: e.code, message: String(e.message || '').slice(0, 300) });
          if (started && !disposed) failover(e.message || '云语音网关错误');
        },
        onClose: (e) => {
          if (started && !disposed) failover(`云语音连接断开（${e.code}）`);
        },
      });
      await gateway.connect({
        providerKind: cfg.providerKind || 'openai-realtime',
        apiKey: cfg.apiKey, baseUrl: cfg.baseUrl, model: cfg.model,
        tools: undefined,
        instructions: '你是 Maxma 实时语音桌面助手。回答简短口语化（每次一两句）。需要看界面或操作电脑时立即调用 desktop_observe / desktop_act 工具，不要猜测坐标。',
      });
      started = true;
      if (disposed) { gateway.close(); throw new Error('会话已关闭'); }
      appendAudit(auditFile, { type: 'connected', providerKind: cfg.providerKind || 'openai-realtime', model: cfg.model || '' });
      return true;
    },
    pushPcmInput(pcmBuf, sourceRate) {
      if (!runner.isReady()) return false;
      // 输入按 16k 单声道 PCM16 发送（源采样率非 16k 先重采样）
      let p16 = pcmBuf;
      if (sourceRate && sourceRate !== 16000) {
        p16 = resamplePcmTo16k(pcmBuf, sourceRate);
        // resamplePcmTo16k 按块边界整数比例安全输出偶数字节
      }
      return gateway.sendAudioPcm(p16);
    },
    interrupt() {
      gateway?.interrupt();
      player.stopAll();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      player.stopAll();
      gateway?.close();
      gateway = null;
      appendAudit(auditFile, { type: 'disposed' });
    },
  };
  return runner;
}

module.exports = { createRealtimeVoiceSessionRunner, CloudAudioStreamPlayer, appendAudit };
