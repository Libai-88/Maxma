import assert from 'node:assert/strict';
import test from 'node:test';
import { matchLocalVoiceCommand } from '../electron/voice-local-intent.cjs';

test('本地打开软件意图：常见自然说法命中白名单并映射到统一 open_app key', () => {
  assert.deepEqual(matchLocalVoiceCommand('打开记事本。'), { kind: 'open_app', appKey: 'notepad', label: '记事本' });
  assert.equal(matchLocalVoiceCommand('帮我打开一下记事本')?.appKey, 'notepad');
  assert.equal(matchLocalVoiceCommand('请启动计算器！')?.appKey, 'calc');
  assert.equal(matchLocalVoiceCommand('打开浏览器')?.appKey, 'msedge');
  assert.equal(matchLocalVoiceCommand('请打开资源管理器')?.appKey, 'explorer');
});

test('本地意图白名单同音别名与后缀容错：实测 ASR 误识「机式本」命中记事本，普通词不误触', () => {
  assert.equal(matchLocalVoiceCommand('打开机式本。')?.appKey, 'notepad');
  assert.equal(matchLocalVoiceCommand('帮我打开计事本软件')?.appKey, 'notepad');
  assert.equal(matchLocalVoiceCommand('打开计算器应用')?.appKey, 'calc');
  assert.equal(matchLocalVoiceCommand('打开机灵鬼'), null);
  assert.equal(matchLocalVoiceCommand('打开机'), null);
});

test('本地意图安全边界：复合指令、非白名单程序、shell、非打开动词一律返回 null 交给 Agent 审批链', () => {
  assert.equal(matchLocalVoiceCommand('打开记事本并输入你好'), null);
  assert.equal(matchLocalVoiceCommand('打开记事本然后关掉'), null);
  assert.equal(matchLocalVoiceCommand('打开cmd'), null);
  assert.equal(matchLocalVoiceCommand('打开powershell'), null);
  assert.equal(matchLocalVoiceCommand('关闭记事本'), null);
  assert.equal(matchLocalVoiceCommand('我们今天讨论怎么打开软件'), null);
  assert.equal(matchLocalVoiceCommand('停止'), null);
  assert.equal(matchLocalVoiceCommand(''), null);
});
