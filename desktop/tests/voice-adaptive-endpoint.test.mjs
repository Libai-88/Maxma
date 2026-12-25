import assert from 'node:assert/strict';
import test from 'node:test';
import { pickPauseBlocks } from '../electron/voice-service.cjs';

const vad = (parts) => ({ parts: new Array(parts).fill(0), opts: { blockMs: 20 } });

test('自适应判停：live 流式短句且 partial 已说完 → 收到 12 块（240ms）', () => {
  // 实测 partial："打开机事本"(1.37s)、"请立即停止"(1.37s) 都是完整短句
  assert.equal(pickPauseBlocks({ vad: vad(68), baseBlocks: 20, streamLive: true, partialText: '打开机事本' }), 12);
  assert.equal(pickPauseBlocks({ vad: vad(68), baseBlocks: 20, streamLive: true, partialText: '请立即停止' }), 12);
  assert.equal(pickPauseBlocks({ vad: vad(40), baseBlocks: 20, streamLive: true, partialText: '往下翻页。' }), 12);
});

test('自适应判停：非 live / 非流式回退（whisper 760ms）一律不动', () => {
  assert.equal(pickPauseBlocks({ vad: vad(68), baseBlocks: 20, streamLive: false, partialText: '打开记事本' }), 20);
  assert.equal(pickPauseBlocks({ vad: vad(68), baseBlocks: 38, streamLive: true, partialText: '打开记事本' }), 12, '长窗 38 在短句上也允许收紧');
  assert.equal(pickPauseBlocks({ vad: vad(200), baseBlocks: 38, streamLive: true, partialText: '请帮我把今天的会议纪要整理成三条重' }), 38, '长句/长 partial 保持原窗');
});

test('自适应判停：悬垂词与悬垂动词结尾绝不收紧（避免把半句当句尾）', () => {
  for (const partial of ['帮我打开', '把窗口关掉', '请帮我', '切换到', '那个', '我想把']) {
    assert.equal(pickPauseBlocks({ vad: vad(60), baseBlocks: 20, streamLive: true, partialText: partial }), 20, `「${partial}」不该被当成句尾`);
  }
});

test('自适应判停：没说够 2 秒但 partial 太长/为空，以及基准窗本来就短时都按 min 处理', () => {
  assert.equal(pickPauseBlocks({ vad: vad(60), baseBlocks: 20, streamLive: true, partialText: '' }), 20, '还没出 partial 不冒险');
  assert.equal(pickPauseBlocks({ vad: vad(60), baseBlocks: 20, streamLive: true, partialText: '一二三四五六七八九十十一十二十三' }), 20);
  assert.equal(pickPauseBlocks({ vad: vad(120), baseBlocks: 20, streamLive: true, partialText: '打开记事本' }), 20, '超过 2 秒的句子不收紧');
  assert.equal(pickPauseBlocks({ vad: vad(60), baseBlocks: 10, streamLive: true, partialText: '打开记事本' }), 10, '不反向放大基准窗');
  assert.equal(pickPauseBlocks({ vad: vad(60), baseBlocks: 20, streamLive: true, partialText: '没问题。' }), 12);
  assert.equal(pickPauseBlocks({ vad: vad(60), baseBlocks: 20, streamLive: true, partialText: '好的。' }), 20, '「好的」以的收尾按悬垂处理');
});