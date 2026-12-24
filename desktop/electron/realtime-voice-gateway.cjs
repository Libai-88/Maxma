/**
 * realtime-voice-gateway.cjs — 可选「极速云语音」Speech-to-Speech 实时网关（默认完全关闭）。
 *
 * 边界与诚实说明：
 *  - 默认 MAXMA_VOICE_REALTIME_API=off 或设置未开启（未勾数据边界/未填 Key）时，本模块不被实例化、绝不发起任何 WS/网络请求。
 *  - 协议适配 OpenAI Realtime WS 风格（OpenAI Realtime beta session.update 字段）与 DashScope Omni 风格；
 *    用户当前未提供任何云实时语音 API Key，云端真实模型表现未经真机验证——所有协议/工具/安全验证基于 mock WS + 真实本地安全服务端。
 *  - 本地桌面动作一律转发本机 desktop-agent-server /execute 回环端点（带 secret、服务端重算风险与原生物理确认、幂等、防洗白），
 *    网关自身绝不直接操控桌面或绕过审批门。工具按 call_id 去重，重复 function_call 事件只执行一次。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_PROCESSED_CALLS = 300;

function buildAdapters() {
  return {
    'openai-realtime': {
      defaultBaseUrl: 'wss://api.openai.com/v1/realtime',
      defaultModel: 'gpt-4o-realtime-preview',
      buildUrl: (baseUrl, model) => {
        const u = baseUrl || 'wss://api.openai.com/v1/realtime';
        return `${u}${u.includes('?') ? '&' : '?'}model=${encodeURIComponent(model || 'gpt-4o-realtime-preview')}`;
      },
      subprotocols: (apiKey) => {
        const cleanKey = String(apiKey || '').replace(/[^A-Za-z0-9_\-]/g, '');
        return ['realtime', `openai-insecure-api-key.${cleanKey}`, 'openai-beta.realtime-v1'];
      },
      sessionUpdate: ({ instructions, tools, voice }) => ({
        type: 'session.update',
        session: {
          modalities: ['text', 'audio'],
          instructions: instructions || '',
          voice: voice || 'alloy',
          input_audio_format: 'pcm16',
          output_audio_format: 'pcm16',
          input_audio_transcription: { model: 'whisper-1' },
          turn_detection: { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500 },
          tools: tools || [], tool_choice: 'auto',
        },
      }),
      inputAppend: (b64) => ({ type: 'input_audio_buffer.append', audio: b64 }),
      toolResultFrames: (callId, output) => [
        { type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: typeof output === 'string' ? output : JSON.stringify(output) } },
        { type: 'response.create' },
      ],
      interruptFrames: () => [{ type: 'response.cancel' }],
      audioDeltaField: (p) => (typeof p.delta === 'string' ? p.delta : null),
      audioDeltaTypes: ['response.audio.delta', 'response.output_audio.delta'],
      transcriptDeltaTypes: ['response.audio_transcript.delta', 'response.output_audio_transcript.delta'],
    },
    'dashscope-omni': {
      defaultBaseUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime',
      defaultModel: 'qwen-omni-turbo-realtime',
      buildUrl: (baseUrl, model) => {
        const u = baseUrl || 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime';
        return `${u}${u.includes('?') ? '&' : '?'}model=${encodeURIComponent(model || 'qwen-omni-turbo-realtime')}`;
      },
      subprotocols: (apiKey) => {
        const cleanKey = String(apiKey || '').replace(/[^A-Za-z0-9_\-]/g, '');
        // DashScope 兼容模式常支持 Authorization 头；纯浏览器子协议通道下用 Bearer 子协议回退（未实测云厂商，Key 验收时按官方 SDK 校准）
        return [`bearer-${cleanKey}`];
      },
      sessionUpdate: ({ instructions, tools, voice }) => ({
        type: 'session.update',
        session: {
          modalities: ['text', 'audio'],
          instructions: instructions || '',
          voice: voice || 'Cherry',
          input_audio_format: 'pcm16',
          output_audio_format: 'pcm16',
          turn_detection: { type: 'server_vad', threshold: 0.5, silence_duration_ms: 500 },
          tools: tools || [], tool_choice: 'auto',
        },
      }),
      inputAppend: (b64) => ({ type: 'input_audio_buffer.append', audio: b64 }),
      toolResultFrames: (callId, output) => [
        { type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: typeof output === 'string' ? output : JSON.stringify(output) } },
        { type: 'response.create' },
      ],
      interruptFrames: () => [{ type: 'response.cancel' }],
      audioDeltaField: (p) => (typeof p.delta === 'string' ? p.delta : null),
      audioDeltaTypes: ['response.audio.delta', 'response.output_audio.delta'],
      transcriptDeltaTypes: ['response.audio_transcript.delta', 'response.output_audio_transcript.delta'],
    },
  };
}

const ADAPTERS = buildAdapters();

/** 纯函数：三态（关闭默认/配置不全异常/完整开启）实时 API 是否允许启动。 */
function isRealtimeApiEnabled(settingsOrObj, env = process.env) {
  if (env.MAXMA_VOICE_REALTIME_API === 'off') return false;
  const cfg = settingsOrObj?.realtimeApi || settingsOrObj || {};
  return cfg.enabled === true && typeof cfg.apiKey === 'string' && cfg.apiKey.trim().length > 0 && cfg.dataBoundaryAck === true;
}

/** 默认 WS 构造（Electron 内置全局 WebSocket + 子协议鉴权，无需第三方 ws 包）。 */
function defaultWebSocketFactory(url, { subprotocols }) {
  return new WebSocket(url, subprotocols);
}

class RealtimeVoiceGateway {
  constructor(opts = {}) {
    this.wsFactory = opts.wsFactory || defaultWebSocketFactory;
    this.onToolCall = opts.onToolCall || null; // async ({ callId, name, args }) => string
    this.onAudioDelta = opts.onAudioDelta || null; // (pcmBuf, sampleRate) => void
    this.onAudioDone = opts.onAudioDone || null;
    this.onInterruptAudio = opts.onInterruptAudio || null;
    this.onUserTranscript = opts.onUserTranscript || null;
    this.onAssistantTranscript = opts.onAssistantTranscript || null;
    this.onError = opts.onError || null;
    this.onClose = opts.onClose || null;
    this.logger = opts.logger || console;
    this.ws = null;
    this.closed = false;
    this.ready = false;
    this.adapter = null;
    this.audioSampleRateOut = 24000;
    this.processedCallIds = new Set();
    this.processedOrder = [];
    this.toolQueue = Promise.resolve();
    this.assistantBuf = '';
  }

  connect(opts) {
    if (this.closed) return Promise.reject(Object.assign(new Error('网关已关闭'), { code: 'gateway_closed' }));
    const kind = ADAPTERS[opts.providerKind] ? opts.providerKind : 'openai-realtime';
    const adapter = ADAPTERS[kind];
    this.adapter = adapter;
    this.audioSampleRateOut = Number(opts.outputSampleRate) > 0 ? Number(opts.outputSampleRate) : 24000;
    const model = opts.model || adapter.defaultModel;
    const url = adapter.buildUrl(opts.baseUrl, model);
    const subprotocols = adapter.subprotocols(opts.apiKey);

    return new Promise((resolve, reject) => {
      let settled = false;
      const failBeforeReady = (code, message) => {
        if (settled) return;
        settled = true;
        this._failConnect = null;
        clearTimeout(timer);
        reject(Object.assign(new Error(message), { code, phase: 'connect' }));
      };
      this._failConnect = failBeforeReady;
      let ws;
      try {
        ws = this.wsFactory(url, { subprotocols, headers: { Authorization: `Bearer ${opts.apiKey}` } });
      } catch (err) {
        failBeforeReady('ws_construct_failed', `实时语音连接创建失败：${err.message || err}`);
        return;
      }
      this.ws = ws;
      const timer = setTimeout(() => {
        failBeforeReady('connect_timeout', '实时语音连接握手超时');
        try { ws.close?.(); } catch { }
      }, opts.connectTimeoutMs || 12_000);
      if (timer.unref) timer.unref();

      const onOpen = () => {
        try {
          this._send(adapter.sessionUpdate({
            instructions: opts.instructions || '你是 Maxma 实时语音助手。回答简短口语化。操作电脑只用 desktop_observe 与 desktop_act 工具。',
            tools: opts.tools || defaultRealtimeTools(),
            voice: opts.voice,
          }));
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            this.ready = true;
            resolve({ ok: true, url, providerKind: kind, model, subprotocols });
          }
        } catch (err) { failBeforeReady('session_update_failed', err.message || String(err)); }
      };
      const onMessage = (data) => this._handleMessage(data);
      const onClose = (ev) => {
        const code = ev && ev.code ? ev.code : 0;
        const reason = (ev && ev.reason) ? String(ev.reason) : '连接关闭';
        this.ready = false;
        if (!settled) { failBeforeReady('ws_closed_before_ready', `实时语音连接未就绪即断开（${code} ${reason}）`); return; }
        if (!this.closed) {
          this.closed = true;
          this.onClose?.({ code, reason });
        }
      };
      const onError = (ev) => {
        const msg = ev?.message || ev?.error?.message || '实时语音 WebSocket 错误';
        if (!settled) { failBeforeReady('ws_error', msg); return; }
        this.onError?.({ code: ev?.code || 'ws_error', message: msg });
      };

      if (typeof ws.addEventListener === 'function') {
        ws.addEventListener('open', onOpen);
        ws.addEventListener('message', (e) => onMessage(e.data));
        ws.addEventListener('close', onClose);
        ws.addEventListener('error', onError);
      } else {
        ws.on('open', onOpen);
        ws.on('message', onMessage);
        ws.on('close', (code, buf) => onClose({ code, reason: buf ? String(buf) : '' }));
        ws.on('error', onError);
      }
    });
  }

  _send(obj) {
    const ws = this.ws;
    if (!ws || ws.readyState === 3 || ws.readyState === 2) throw Object.assign(new Error('实时语音连接已断开'), { code: 'ws_not_open' });
    const raw = JSON.stringify(obj);
    if (typeof ws.send === 'function') ws.send(raw);
  }

  sendAudioPcm(pcm16k) {
    if (!this.ready || this.closed || !pcm16k || !pcm16k.length) return false;
    try {
      this._send(this.adapter.inputAppend(Buffer.from(pcm16k).toString('base64')));
      return true;
    } catch { return false; }
  }

  sendToolResult(callId, output) {
    if (this.closed) return false;
    try {
      for (const f of this.adapter.toolResultFrames(callId, output)) this._send(f);
      return true;
    } catch { return false; }
  }

  interrupt() {
    try { for (const f of this.adapter.interruptFrames()) this._send(f); } catch { }
    try { this.onInterruptAudio?.(); } catch { }
  }

  _markCallSeen(callId) {
    if (this.processedCallIds.has(callId)) return false;
    this.processedCallIds.add(callId);
    this.processedOrder.push(callId);
    if (this.processedOrder.length > MAX_PROCESSED_CALLS) this.processedCallIds.delete(this.processedOrder.shift());
    return true;
  }

  _handleMessage(data) {
    let msg;
    try { msg = JSON.parse(typeof data === 'string' ? data : String(data)); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    const type = msg.type;

    if (type === 'error') {
      const code = String(msg.error?.code || msg.error?.type || 'realtime_api_error').slice(0, 64);
      const errMsg = String(msg.error?.message || '实时语音服务端返回错误').slice(0, 300);
      if (!this.ready && typeof this._failConnect === 'function') {
        this._failConnect(code, errMsg);
        try { this.ws?.close?.(); } catch { }
        return;
      }
      this.onError?.({ code, message: errMsg });
      return;
    }
    if (type === 'input_audio_buffer.speech_started') {
      // 服务端 VAD 检测到用户插话：立即取消当前模型生成并停本地播放
      this.interrupt();
      return;
    }
    if (type === 'response.function_call_arguments.done') {
      const callId = String(msg.call_id || '');
      const name = String(msg.name || '');
      if (!callId || this.closed) return;
      if (!this._markCallSeen(callId)) return; // 同一 call_id 绝不执行第二次
      let args = {};
      try { args = JSON.parse(typeof msg.arguments === 'string' ? msg.arguments : '{}'); } catch { args = {}; }
      this.toolQueue = this.toolQueue.then(async () => {
        let output;
        try {
          if (typeof this.onToolCall !== 'function') output = JSON.stringify({ ok: false, error: '未配置工具执行桥' });
          else output = await this.onToolCall({ callId, name, args });
        } catch (err) {
          output = JSON.stringify({ ok: false, error: err?.message || String(err) });
        }
        if (!this.closed) this.sendToolResult(callId, output);
      }).catch(() => {});
      return;
    }
    if (this.adapter.audioDeltaTypes.includes(type)) {
      const b64 = this.adapter.audioDeltaField(msg);
      if (b64 && typeof this.onAudioDelta === 'function') {
        try { this.onAudioDelta(Buffer.from(b64, 'base64'), this.audioSampleRateOut); } catch { }
      }
      return;
    }
    if (this.adapter.transcriptDeltaTypes.includes(type)) {
      const t = typeof msg.delta === 'string' ? msg.delta : '';
      if (t) this.assistantBuf += t;
      return;
    }
    if (type === 'response.audio.done' || type === 'response.output_audio.done') {
      this.onAudioDone?.();
      return;
    }
    if (type === 'response.done') {
      this.onAudioDone?.();
      if (this.assistantBuf.trim()) {
        const txt = this.assistantBuf.trim();
        this.assistantBuf = '';
        this.onAssistantTranscript?.(txt);
      }
      return;
    }
    if (type === 'conversation.item.input_audio_transcription.completed') {
      const txt = String(msg.transcript || '').trim();
      if (txt) this.onUserTranscript?.(txt);
      return;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    try { this.ws?.close?.(1000, 'client-close'); } catch { try { this.ws?.close?.(); } catch { } }
    this.ws = null;
  }
}

/** 本地 desktop-agent-server 回环执行桥：全部动作经本地安全服务端（原生确认/防洗白/幂等/只读权限）执行。 */
function createDesktopAgentExecutor({ dataDir, fetchImpl = fetch, permissionMode = 'auto', configPath }) {
  const cfgPath = configPath || path.join(dataDir, 'api', 'data', 'desktop-agent.json');
  return async function executeTool({ callId, name, args }) {
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch { return JSON.stringify({ ok: false, error: '本地桌面服务未运行' }); }
    if (!cfg || typeof cfg.port !== 'number' || typeof cfg.secret !== 'string') return JSON.stringify({ ok: false, error: '本地桌面配置无效' });
    let serverAction, serverArgs;
    if (name === 'desktop_observe') {
      serverAction = 'snapshot';
      serverArgs = {
        mode: 'controls', // 实时语音强制纯控件模式，绝不给语音流模型回传大 base64 截图
        maxControls: Math.min(96, Math.max(8, Number(args?.maxControls) || 64)),
        ...(args?.filter ? { filter: String(args.filter).slice(0, 60) } : {}),
        ...(typeof args?.sinceSnapshot === 'boolean' ? { sinceSnapshot: args.sinceSnapshot } : {}),
      };
    } else if (name === 'desktop_act') {
      serverAction = Array.isArray(args?.steps) ? 'macro' : String(args?.action || '');
      serverArgs = { ...(args || {}) };
    } else {
      return JSON.stringify({ ok: false, error: `实时语音网关仅开放 desktop_observe/desktop_act，拒绝工具：${name}` });
    }
    serverArgs.permissionMode = permissionMode;
    const requestId = 'rtapi-' + crypto.createHash('sha256').update(`${callId}|${serverAction}`).digest('hex').slice(0, 26);
    try {
      const res = await fetchImpl(`http://127.0.0.1:${cfg.port}/execute`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-maxma-desktop-secret': cfg.secret },
        body: JSON.stringify({ action: serverAction, args: serverArgs, request_id: requestId }),
        signal: AbortSignal.timeout(30_000),
      });
      const r = await res.json().catch(() => null);
      if (!r) return JSON.stringify({ ok: false, error: `本地服务响应异常 HTTP ${res.status}` });
      const out = JSON.stringify(r.ok
        ? { ok: true, data: r.data || null }
        : { ok: false, code: r.code || 'failed', error: r.error || '执行失败', ...(typeof r.completedSteps === 'number' ? { completedSteps: r.completedSteps } : {}) });
      return out.length > 2200 ? JSON.stringify({ ok: Boolean(r.ok), truncated: true, preview: out.slice(0, 2050) }) : out;
    } catch (err) {
      return JSON.stringify({ ok: false, code: 'network_error', error: err?.message || String(err) });
    }
  };
}

function defaultRealtimeTools() {
  return [
    {
      type: 'function', name: 'desktop_observe',
      description: '读取当前 Windows 前台应用的原生控件列表（纯文本，不截图）。',
      parameters: { type: 'object', additionalProperties: false, properties: { filter: { type: 'string' }, maxControls: { type: 'integer' } } },
    },
    {
      type: 'function', name: 'desktop_act',
      description: '执行桌面原生动作（invoke/type/open_app 等）或低风险 steps 宏。',
      parameters: { type: 'object', additionalProperties: false, required: ['action', 'requestKey'], properties: {
        action: { type: 'string' }, requestKey: { type: 'string' }, targetId: { type: 'string' }, text: { type: 'string' }, appName: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' },
      } },
    },
  ];
}

/** 地址校验：正式只允许 wss:// 或 https://；本机 mock 测试放行 ws://127.0.0.1 / ws://localhost。 */
function isValidRealtimeBaseUrl(raw) {
  const u = String(raw || '').trim();
  if (!u) return true; // 留空走适配器默认地址
  return /^wss:\/\//i.test(u) || /^https:\/\//i.test(u) || /^ws:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(u);
}

module.exports = {
  RealtimeVoiceGateway, createDesktopAgentExecutor, isRealtimeApiEnabled, isValidRealtimeBaseUrl, defaultRealtimeTools, ADAPTERS,
};
