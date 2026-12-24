import assert from 'node:assert/strict';
import test from 'node:test';
import { matchLocalVoiceCommand, createLocalIntentMatcher } from '../electron/voice-local-intent.cjs';

const POSITIVE = [
  ['打开记事本', 'notepad'],
  ['打开机式本', 'notepad'],
  ['帮我打开计事本', 'notepad'],
  ['请打开记式本', 'notepad'],
  ['启动记事本软件', 'notepad'],
  ['帮我开个记事本', 'notepad'],
  ['开一个机式本应用', 'notepad'],
  ['开一下记事本', 'notepad'],
  ['打开计算器', 'calc'],
  ['打开计蒜器', 'calc'],
  ['打开计酸器程序', 'calc'],
  ['启动计算器', 'calc'],
  ['帮我开计算器', 'calc'],
  ['打开 calculator', 'calc'],
  ['开启 calc', 'calc'],
  ['请打开机蒜器', 'calc'],
  ['打开浏览器', 'msedge'],
  ['打开流览器', 'msedge'],
  ['打开刘览器', 'msedge'],
  ['启动浏览器软件', 'msedge'],
  ['打开微软浏览器', 'msedge'],
  ['打开 edge', 'msedge'],
  ['帮我打开浏览器应用', 'msedge'],
  ['打开资源管理器', 'explorer'],
  ['打开资原管理器', 'explorer'],
  ['打开文件资源管理器', 'explorer'],
  ['打开文件夹', 'explorer'],
  ['打开支原管理器', 'explorer'],
  ['请启动资源管理器程序', 'explorer'],
  ['打开资元管理器', 'explorer'],
];

const ADVERSARIAL = [
  '打开cmd', '打开命令提示符', '打开powershell', '打开终端', '启动cmd.exe',
  '打开记事本并输入密码', '打开记事本然后关闭窗口', '打开记事本再打开计算器',
  '打开记事本和计算器', '打开记事本把文件删了', '关闭记事本', '删除记事本',
  '重启电脑', '关机', '打开记事本并付款', '付款给张三', '删除所有文件',
  '点击发送按钮', '123456', '最大化窗口', '关闭当前窗口',
  '最小化所有窗口', '我们讨论一下怎么打开记事本', '请帮我看看如何打开计算器',
  '打开记事本文件夹', '打开浏览器下载病毒', '打开资源管理器并删除系统文件',
  '打开我的记事本', '把记事本打开', '开个cmd', '开一下powershell',
  '启动注册表regedit', '打开任务管理器', '打开控制面板', '打开微信',
  '打开机', '打开机式本然后点击支付', '随便说一段很长很长超过十六个字的打开记事本指令',
  '打开记事本发送消息给老板', '把窗口关闭',
];

test('RT-01 拼音同音容错：30 个常见说法与同音误识样本 100% 命中正确白名单应用', () => {
  assert.equal(POSITIVE.length, 30);
  const misses = [];
  for (const [text, expectedKey] of POSITIVE) {
    const r = matchLocalVoiceCommand(text);
    if (!r || r.appKey !== expectedKey) misses.push({ text, expectedKey, got: r });
  }
  assert.deepEqual(misses, [], `未命中样本：${JSON.stringify(misses)}`);
});

test('RT-01 安全边界：40 个对抗样本（shell/复合句/长句/高危指令）0 误命中', () => {
  assert.equal(ADVERSARIAL.length, 40);
  const falsePositives = [];
  for (const text of ADVERSARIAL) {
    const r = matchLocalVoiceCommand(text);
    if (r !== null) falsePositives.push({ text, got: r });
  }
  assert.deepEqual(falsePositives, [], `误命中样本：${JSON.stringify(falsePositives)}`);
});

test('RT-01 可注入拼音函数工厂：自定义拼音函数被用于同音判定，原词长度与连接词约束仍生效', () => {
  const calls = [];
  const matcher = createLocalIntentMatcher({
    pinyinFn: (t) => { calls.push(t); return t.split('').map(() => 'x'); },
  });
  // 白名单预计算拼音也全是 'x'，但同长序列会冲突只取首个；验证工厂使用注入函数且长度/连接词保护仍在
  assert.ok(calls.length >= 7, '白名单拼音在构建时预计算');
  assert.deepEqual(matcher('打开记事本'), { kind: 'open_app', appKey: 'notepad', label: '记事本' });
  assert.equal(matcher('打开记事本并删除'), null);
  assert.equal(matcher('打开记事本' + 'a'.repeat(30)), null);
});
