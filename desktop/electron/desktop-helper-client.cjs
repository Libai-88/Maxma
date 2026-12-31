/**
 * desktop-helper-client.cjs — desktop-helper.exe 常驻子进程 JSON Lines 通道。
 * 职责：懒启动、按 id 配对请求/响应、事件分发、超时（非幂等动作超时标记 outcome_unknown 由上层决定）、
 * 崩溃后清队列并重启、父进程退出前清理。语音 TTS 用实例可传 ttsOnly: true 强制隔离桌面写操作。
 */
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

class HelperClient {
  constructor(opts = {}) {
    this.exePath = opts.exePath;
    this.ttsOnly = !!opts.ttsOnly;
    this.logger = opts.logger || console;
    this.spawnImpl = opts.spawnImpl || spawn;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    this.child = null;
    this.starting = null;
    this.closed = false;
    this.buffer = '';
    this.workDir = opts.workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-helper-'));
    this.ownsWorkDir = !opts.workDir;
    this.generation = 0;
  }

  onEvent(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  isRunning() {
    return !!(this.child && this.child.exitCode === null && !this.child.killed);
  }

  emitEvent(ev) {
    for (const fn of [...this.listeners]) {
      try { fn(ev); } catch { /* listener isolation */ }
    }
  }

  async ensureStarted() {
    if (this.closed) throw Object.assign(new Error('助手客户端已关闭'), { code: 'desktop_not_running' });
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
    if (!this.starting) {
      this.starting = this.launch().finally(() => { this.starting = null; });
    }
    return this.starting;
  }

  launch() {
    if (!fs.existsSync(this.exePath)) throw Object.assign(new Error(`desktop-helper.exe 不存在：${this.exePath}`), { code: 'desktop_not_running' });
    const args = this.ttsOnly ? ['--tts-only'] : [];
    const child = this.spawnImpl(this.exePath, args, { cwd: this.workDir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const gen = ++this.generation;
    this.child = child;
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (this.generation !== gen) return;
      this.buffer += chunk;
      if (this.buffer.length > 16 * 1024 * 1024) { this.restartAfterCrash(new Error('helper stdout 缓冲溢出')); return; }
      let idx;
      while ((idx = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (line) this.handleLine(line, child);
      }
    });
    child.stderr.on('data', (d) => {
      this.logger.debug?.(`[desktop-helper stderr] ${String(d).slice(0, 300)}`);
    });
    child.on('error', (err) => {
      if (this.child === child) this.restartAfterCrash(err);
    });
    child.once('exit', (code) => {
      if (this.child === child) this.restartAfterCrash(new Error(`desktop-helper 退出 code=${code}`), false);
    });
    child.stdin.on('error', () => {});

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error('desktop-helper 启动握手超时')); }, 8000);
      this.requestOn(child, 'ping', {}, 6000).then((data) => {
        clearTimeout(timer);
        resolve(child);
      }).catch((err) => { clearTimeout(timer); reject(err); });
    });
  }

  requestOn(child, cmd, args, timeoutMs) {
    const id = this.nextId++;
    const payload = { id, cmd, ...(args || {}) };
    const isWrite = ['click', 'type', 'press', 'invoke', 'focus', 'open_app', 'navigate_folder'].includes(cmd);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          const code = isWrite ? 'outcome_unknown' : 'asr_timeout';
          reject(Object.assign(new Error(`命令 ${cmd} 超时`), { code, retryable: false }));
        }
      }, timeoutMs);
      if (timer.unref) timer.unref();
      this.pending.set(id, { resolve, reject, timer, cmd, child });
      try {
        child.stdin.write(JSON.stringify(payload) + '\n');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(Object.assign(new Error(err.message), { code: isWrite ? 'outcome_unknown' : 'desktop_not_running' }));
      }
    });
  }

  handleLine(line, fromChild) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg && msg.id != null && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (p.child !== fromChild && p.cmd !== 'ping') {
        p.reject(Object.assign(new Error('助手已重启，结果不确定'), { code: 'outcome_unknown' }));
      } else if (msg.ok) {
        p.resolve(msg.data);
      } else {
        p.reject(Object.assign(new Error(msg.error || '命令失败'), { code: msg.code || 'command_failed' }));
      }
      return;
    }
    if (msg && msg.event) this.emitEvent(msg);
  }

  async request(cmd, args = {}, timeoutMs) {
    await this.ensureStarted();
    let ms = timeoutMs;
    if (!ms) {
      ms = cmd === 'type' ? Math.min(20000, 5000 + String(args.text || '').length * 20) : 5000;
    }
    return this.requestOn(this.child, cmd, args, ms);
  }

  restartAfterCrash(err, autoRestart = true) {
    const old = this.child;
    this.child = null;
    this.buffer = '';
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      const isWrite = ['click', 'type', 'press', 'invoke', 'focus', 'open_app', 'navigate_folder'].includes(p.cmd);
      p.reject(Object.assign(new Error('桌面助手连接中断，动作结果未知'), { code: isWrite ? 'outcome_unknown' : 'desktop_not_running', cause: err }));
    }
    this.pending.clear();
    if (old && old.exitCode === null) {
      try { old.kill(); } catch { /* ignore */ }
    }
    this.emitEvent({ event: 'helper_down', error: err ? err.message : 'down', autoRestart });
  }

  /** 同步兜底停机：用于 before-quit（不等待 async Promise 时确保助手进程树立即被回收、不留孤儿）。 */
  stopSync() {
    this.closed = true;
    const child = this.child;
    this.child = null;
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(Object.assign(new Error('进程退出'), { code: 'desktop_not_running' })); }
    this.pending.clear();
    if (child && child.exitCode === null) {
      try { child.stdin.end(); } catch { }
      try { child.kill(); } catch { }
      if (child.pid) { try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { } }
    }
    if (this.ownsWorkDir) { try { fs.rmSync(this.workDir, { recursive: true, force: true }); } catch { } }
  }

  async stop({ gracefulMs = 1500 } = {}) {
    this.closed = true;
    const child = this.child;
    this.child = null;
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(Object.assign(new Error('已关闭'), { code: 'desktop_not_running' })); }
    this.pending.clear();
    if (child && child.exitCode === null) {
      try { child.stdin.write(JSON.stringify({ id: this.nextId++, cmd: 'exit' }) + '\n'); } catch { /* ignore */ }
      try { child.stdin.end(); } catch { /* ignore */ }
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill(); } catch { /* ignore */ }
          if (child.pid) try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { }
          resolve();
        }, gracefulMs);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    if (this.ownsWorkDir) { try { fs.rmSync(this.workDir, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
}

module.exports = { HelperClient };
