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

test('本地按键意图：单步锚定说法命中白名单 press，按键与确认语正确', () => {
  assert.deepEqual(matchLocalVoiceCommand('往下翻页。'), { kind: 'press', keys: ['pagedown'], label: '往下翻页', confirm: '已往下翻页' });
  assert.equal(matchLocalVoiceCommand('帮我往上翻一下')?.keys[0], 'pageup');
  assert.deepEqual(matchLocalVoiceCommand('滚到最底部')?.keys, ['ctrl', 'end']);
  assert.deepEqual(matchLocalVoiceCommand('回到顶部')?.keys, ['ctrl', 'home']);
  assert.deepEqual(matchLocalVoiceCommand('帮我切换窗口')?.keys, ['alt', 'tab']);
  assert.deepEqual(matchLocalVoiceCommand('复制')?.keys, ['ctrl', 'c']);
  assert.deepEqual(matchLocalVoiceCommand('粘贴一下')?.keys, ['ctrl', 'v']);
  assert.deepEqual(matchLocalVoiceCommand('全选')?.keys, ['ctrl', 'a']);
  assert.deepEqual(matchLocalVoiceCommand('保存一下')?.keys, ['ctrl', 's']);
  assert.deepEqual(matchLocalVoiceCommand('撤销')?.keys, ['ctrl', 'z']);
  assert.deepEqual(matchLocalVoiceCommand('回到桌面')?.keys, ['win', 'd']);
});

test('本地按键意图安全边界：复合句/带宾语/非白名单动作绝不本地直通（交给 Agent 审批链）', () => {
  for (const s of ['往下翻页然后复制', '复制这个文件到桌面', '把文件复制到D盘', '保存并关闭', '切换到微信', '关闭记事本', '关闭当前窗口', '把窗口关闭', '最大化窗口', '粘贴到表格里', '桌面', '滚到第10页', '撤回刚才那句话', '']) {
    assert.equal(matchLocalVoiceCommand(s), null, `「${s}」不应命中本地按键通道`);
  }
});
