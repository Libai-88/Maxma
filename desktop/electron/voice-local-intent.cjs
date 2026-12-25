/**
 * voice-local-intent.cjs — 高频简单语音指令本地意图匹配（0 LLM token、毫秒级路由）。
 *
 * 思路借鉴开源语音助手（Opensky MIT、Cortana/语音助手的 local intent fallback）：
 * 明确、单步、白名单内的本地命令（如「打开记事本」）直接本地执行并本地朗读确认；
 * 任何复合指令（「打开记事本并输入…」）、非白名单软件（cmd/powershell 等）一律返回 null，
 * 交回常规 Whisper → Agent（desktop_observe/desktop_act 原生 UIA 工具）链路处理。
 *
 * RT-01 同音容错：精确别名未命中时，用 pinyin-pro（MIT，预打包 vendor 单文件）把剩余词转无声调拼音，
 * 与白名单应用名词的预计算拼音序列**完全相等**才命中（「机式本」= ji shi ben =「记事本」）。
 */
'use strict';

const { normalizeForCompare } = require('./voice-live-session.cjs');
const { resolveOpenApp } = require('./desktop-policy.cjs');

// 仅白名单内置安全应用；映射值走 desktop-policy 的 resolveOpenApp 单源解析，不拼接任何路径或参数
const OPEN_APP_LOCAL_MAP = new Map([
  ['记事本', { key: 'notepad', label: '记事本' }],
  ['notepad', { key: 'notepad', label: '记事本' }],
  ['计算器', { key: 'calc', label: '计算器' }],
  ['calc', { key: 'calc', label: '计算器' }],
  ['calculator', { key: 'calc', label: '计算器' }],
  ['浏览器', { key: 'msedge', label: 'Edge 浏览器' }],
  ['edge', { key: 'msedge', label: 'Edge 浏览器' }],
  ['微软浏览器', { key: 'msedge', label: 'Edge 浏览器' }],
  ['microsoftedge', { key: 'msedge', label: 'Edge 浏览器' }],
  ['资源管理器', { key: 'explorer', label: '文件资源管理器' }],
  ['文件资源管理器', { key: 'explorer', label: '文件资源管理器' }],
  ['文件夹', { key: 'explorer', label: '文件资源管理器' }],
  ['explorer', { key: 'explorer', label: '文件资源管理器' }],
]);

// 平翘舌差异（如「支」zhi 与「资」zi 不同音）等非纯同音的少量已知安全别名仍保留精确兜底
const APP_NOUN_ALIASES = new Map([
  ['记事簿', 'notepad'],
  ['支原管理器', 'explorer'],
]);
const PINYIN_NOUNS = [
  ['记事本', 'notepad'],
  ['计算器', 'calc'],
  ['浏览器', 'msedge'],
  ['微软浏览器', 'msedge'],
  ['资源管理器', 'explorer'],
  ['文件资源管理器', 'explorer'],
  ['文件夹', 'explorer'],
];
const LABEL_BY_KEY = new Map([
  ['notepad', '记事本'], ['calc', '计算器'], ['msedge', 'Edge 浏览器'], ['explorer', '文件资源管理器'],
]);
const PREFIX_RE = /^(?:帮我|请|麻烦你|麻烦|给我)?(?:打开一下|打开|启动|开启|开一下|开一个|开个|开)/;
const SUFFIX_RE = /(?:软件|程序|应用|一下)$/;
const FORBIDDEN_CONNECTOR_RE = /[并再和跟把]|然后/;

/**
 * 单步按键类本地指令（Opensky 式「不用模型也能办」的扩展）：
 * 整句锚定正则，一条说法只对应一个按键组合，不含宾语/连接词；命中即由主进程直接派发原生 press。
 * 「往下翻「下一章」」这类带后文、或「复制到桌面」这类带去处的话都不会命中，仍走 Agent 审批链。
 */
const PRESS_INTENTS = [
  { re: /^(?:帮我|请|麻烦你?|给我)?(?:往下|向下)(?:翻|滚|滑)(?:动)?(?:一?页|一?下|一?屏)?$/, keys: ['pagedown'], label: '往下翻页', confirm: '已往下翻页' },
  { re: /^(?:帮我|请|麻烦你?|给我)?(?:往上|向上)(?:翻|滚|滑)(?:动)?(?:一?页|一?下|一?屏)?$/, keys: ['pageup'], label: '往上翻页', confirm: '已往上翻页' },
  { re: /^(?:帮我|请|麻烦你?|给我)?(?:滚|翻|滑)(?:到|去)(?:最)?(?:底|底部|下面)$/, keys: ['ctrl', 'end'], label: '滚到页面底部', confirm: '已滚到最底部' },
  { re: /^(?:帮我|请|麻烦你?|给我)?(?:滚|翻|滑|回)(?:到|去)(?:最)?(?:顶|顶部|上面)$/, keys: ['ctrl', 'home'], label: '回到页面顶部', confirm: '已回到最顶部' },
  { re: /^(?:帮我|请|麻烦你?|给我)?(?:切换|换|切)(?:一下|下)?(?:一个)?窗口$/, keys: ['alt', 'tab'], label: '切换窗口', confirm: '已切换窗口' },
  { re: /^(?:帮我|请|麻烦你?|给我)?切换到?(?:下一个|下个)窗口$/, keys: ['alt', 'tab'], label: '切换窗口', confirm: '已切换窗口' },
  { re: /^(?:帮我|请|麻烦你?|给我)?(?:复制|拷贝)(?:一下)?$/, keys: ['ctrl', 'c'], label: '复制', confirm: '已复制' },
  { re: /^(?:帮我|请|麻烦你?|给我)?粘贴(?:一下)?$/, keys: ['ctrl', 'v'], label: '粘贴', confirm: '已粘贴' },
  { re: /^(?:帮我|请|麻烦你?|给我)?全选(?:一下)?$/, keys: ['ctrl', 'a'], label: '全选', confirm: '已全选' },
  { re: /^(?:帮我|请|麻烦你?|给我)?保存(?:一下|当前文件|文件)?$/, keys: ['ctrl', 's'], label: '保存', confirm: '已保存' },
  { re: /^(?:帮我|请|麻烦你?|给我)?(?:撤销|撤回)(?:一下|上一步|刚才那步)?$/, keys: ['ctrl', 'z'], label: '撤销', confirm: '已撤销' },
  // 注意：刻意不收录「关闭当前窗口」（Alt+F4）——关闭前台窗口可能丢未保存内容，属高危动作，
  // 必须走 Agent 审批链（RT-01 对抗样本里「关闭当前窗口」明确要求不得本地直通）。
  { re: /^(?:帮我|请|麻烦你?|给我)?(?:回到|回|返回)桌面$/, keys: ['win', 'd'], label: '回到桌面', confirm: '已回到桌面' },
];

let cachedPinyinMod = null;
function defaultPinyin(text) {
  if (!cachedPinyinMod) cachedPinyinMod = require('./vendor/pinyin-pro.cjs');
  return cachedPinyinMod.pinyin(text, { toneType: 'none', type: 'array' });
}

/** 纯函数工厂：可注入 pinyinFn(text) => string[] 便于单测与替换实现。 */
function createLocalIntentMatcher({ pinyinFn = defaultPinyin } = {}) {
  const pinyinToKey = new Map();
  for (const [noun, key] of PINYIN_NOUNS) {
    try {
      const seq = pinyinFn(noun).join(' ');
      if (seq && !pinyinToKey.has(seq)) pinyinToKey.set(seq, key);
    } catch { /* 预计算失败跳过该词条 */ }
  }

  return function matchLocalVoiceCommand(text) {
    const n = normalizeForCompare(text);
    if (!n || n.length > 16) return null;
    for (const it of PRESS_INTENTS) {
      if (it.re.test(n)) return { kind: 'press', keys: it.keys.slice(), label: it.label, confirm: it.confirm };
    }
    const m = n.match(PREFIX_RE);
    if (!m) return null;
    let rest = n.slice(m[0].length);
    // 剥掉「帮我开（一个/个）记事本」中前缀后紧跟的量词，以及「软件/程序/应用/一下」尾缀
    rest = rest.replace(/^(?:一个|个)/, '').replace(SUFFIX_RE, '');
    if (!rest || FORBIDDEN_CONNECTOR_RE.test(rest)) return null;

    let key = OPEN_APP_LOCAL_MAP.get(rest)?.key || APP_NOUN_ALIASES.get(rest) || null;
    if (!key) {
      let seq = '';
      try { seq = pinyinFn(rest).join(' '); } catch { return null; }
      key = (seq && pinyinToKey.get(seq)) || null;
    }
    const resolved = key ? resolveOpenApp(key) : null;
    if (!resolved || !resolved.ok) return null;
    return { kind: 'open_app', appKey: key, label: LABEL_BY_KEY.get(key) || rest };
  };
}

const defaultMatcher = createLocalIntentMatcher();

function matchLocalVoiceCommand(text) {
  return defaultMatcher(text);
}

module.exports = { matchLocalVoiceCommand, createLocalIntentMatcher, OPEN_APP_LOCAL_MAP };
