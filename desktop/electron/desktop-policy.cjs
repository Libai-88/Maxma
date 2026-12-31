/**
 * desktop-policy.cjs — 桌面动作风险分级与确认策略单源（主进程服务端强制执行，模型不可降级）。
 *
 * 安全规则：
 *  - 付款 > 删除 > 发消息/提交 > 普通动作；模型自报 riskLevel 只能升险，不能降级命中的按钮文案关键字。
 *  - 关键字只匹配「目标按钮/控件文案」（targetLabel / 缓存快照中的控件名），绝不拿「要输入到文档里的 text」判高危
 *    （否则在记事本里打一句「讨论支付流程」都会弹支付确认）。
 *  - payment / delete 必须弹出原生确认窗且只接受非注入的物理鼠标点击；send 弹确认窗但允许常规人工点击确认。
 */
'use strict';

const PAYMENT_RE = /(支付|付款|购买|充值|确认订单|立即购买|去结算|确认支付|pay now|checkout|place order|payment)/i;
const DELETE_RE = /(删除|移除|清空|格式化|永久删除|彻底删除|\bdelete\b)/i;
const SEND_LABEL_RE = /^(发送|发表|发布|提交|提交订单|下单|立即提交|send|submit|publish|post)[\s!！]?$/i;

const DESKTOP_ACTIONS = new Set(['status', 'snapshot', 'screenshot', 'focus', 'invoke', 'click', 'scroll', 'type', 'press', 'wait', 'stop', 'open_app', 'navigate_folder', 'maximize', 'restore', 'macro']);
const TOOL_ACT_ACTIONS = new Set(['focus', 'invoke', 'click', 'scroll', 'type', 'press', 'wait', 'stop', 'open_app', 'navigate_folder']);

const OPEN_APP_WHITELIST = new Map([
  ['notepad', 'notepad.exe'],
  ['notepad.exe', 'notepad.exe'],
  ['记事本', 'notepad.exe'],
  ['calc', 'calc.exe'],
  ['calculator', 'calc.exe'],
  ['calc.exe', 'calculator.exe'],
  ['计算器', 'calculator.exe'],
  ['msedge', 'msedge.exe'],
  ['msedge.exe', 'msedge.exe'],
  ['edge', 'msedge.exe'],
  ['explorer', 'explorer.exe'],
  ['explorer.exe', 'explorer.exe'],
]);

function controlLabelOf(args, cachedLabel) {
  const fromCache = typeof cachedLabel === 'string' && cachedLabel.trim() ? cachedLabel.trim() : '';
  const label = fromCache || (typeof args?.targetLabel === 'string' ? args.targetLabel : '');
  return String(label || '').slice(0, 200);
}

function classifyDesktopAction(action, args = {}, cachedLabel = '') {
  const label = controlLabelOf(args, cachedLabel);
  const declared = String(args.riskLevel || 'normal').toLowerCase();

  if (declared === 'payment' || (action !== 'type' && PAYMENT_RE.test(label))) {
    return { risk: 'payment', reason: declared === 'payment' ? '调用方标记为付款操作' : `目标按钮命中付款关键字（${label}）`, nativeConfirm: true, strictPhysical: true };
  }
  if (declared === 'delete' || (action !== 'type' && DELETE_RE.test(label))) {
    return { risk: 'delete', reason: declared === 'delete' ? '调用方标记为删除操作' : `目标按钮命中删除关键字（${label}）`, nativeConfirm: true, strictPhysical: true };
  }
  if (declared === 'send' || (['click', 'invoke'].includes(action) && SEND_LABEL_RE.test(label))) {
    return { risk: 'send', reason: declared === 'send' ? '调用方标记为发送/提交操作' : `目标为发送/提交按钮（${label}）`, nativeConfirm: true, strictPhysical: false };
  }
  if (['status', 'snapshot', 'screenshot', 'wait', 'stop'].includes(action)) return { risk: 'read', reason: '只读或等待动作', nativeConfirm: false };
  if (['focus', 'scroll', 'maximize', 'restore'].includes(action)) return { risk: 'low', reason: '窗口焦点或滚动等低风险操作', nativeConfirm: false };
  return { risk: 'normal', reason: '普通桌面点击/输入操作', nativeConfirm: false };
}

function resolveOpenApp(appName) {
  const key = String(appName || '').trim().toLowerCase();
  const mapped = OPEN_APP_WHITELIST.get(key);
  if (!mapped) return { ok: false, error: `open_app 仅允许白名单内置应用（notepad / calc / msedge / explorer），不支持：${appName}` };
  // 使用绝对系统路径不拼接 shell，直接 CreateProcess
  return { ok: true, target: mapped };
}

module.exports = { DESKTOP_ACTIONS, TOOL_ACT_ACTIONS, classifyDesktopAction, resolveOpenApp };
