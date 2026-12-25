/**
 * lib/voice-intent-class.ts — 语音回合的「快慢车道」判定（纯函数，零依赖、零网络）。
 *
 * 背景（为什么需要它）：
 * 语音通道原来恒定传 `thinking: 'off'`，理由是不关思考时首字要等 5~20s。代价是
 * **模型在屏幕控件里选不中目标**——跨应用、要看两三个控件再决定的任务基本做不了。
 * 开源同类项目的共同做法不是「全局关思考」，而是把这条通道拆成两半：
 *
 * - MiniSkydive（Apache-2.0）：fast mode 立刻执行界面动作与口语回复，planning mode
 *   才做成功校验、回看之前屏幕、跑 shell。思考档位按任务性质给，不是一个全局开关。
 * - Opensky（MIT）：能用本机信息判定的指令（open calculator / scroll down）根本不调模型，
 *   只把真正要看屏幕的请求发出去；DeepSeek 那一路才是 thinking off。
 * - localdive（Apache-2.0）：每步「读无障碍树 → 一次前向给动作打分 → 达标执行、不达标问人 →
 *   执行后看屏幕有没有变化」，把智能放在短循环里，而不是一次想完全程。
 * - SlimSkydive（MIT）：把「用户说完」之后的等待压到 0ms 靠的是**说话时预取**（AX + 控件标注），
 *   不是砍掉模型思考。
 *
 * 结论落到这里：延迟该从「等待」里省（预取、本地直通、早停），不该从「模型能想多少」里省。
 * 所以按指令形态分三档，而不是一律 off。
 */

export type VoiceLane = 'fast' | 'balanced' | 'plan'

export interface VoiceTurnProfile {
  lane: VoiceLane
  thinking: 'off' | 'minimal' | 'medium'
  /** 命中判定的依据，写进日志便于回看「为什么这一句走了快车道」。 */
  reason: string
}

/** 多步/顺序：一句里塞了连续动作。 */
const MULTI_STEP = /(然后|接着|之后|并且|顺便|最后|同时|再[把帮我点打开输关搬]|说完再)/
/** 校验/核对：需要回头确认结果对不对。 */
const VERIFY = /(核对|检查|确认一下|对一遍|有没有|是否正确|看看是不是|验证|复查|校对)/
/** 条件分支。 */
const CONDITION = /(如果|要是|的话|否则|不然|万一)/
/** 批量/遍历：一个动作要重复到多个目标上。「都」单独出现歧义大，只跟动作词才算全量。 */
const BULK = /(所有|全部|每一个|每个|批量|逐条|逐个|逐一|一个个|依次|挨个|都(?:给|帮|要|改|重|删|移|上传|下载|打开|关|干|填|导))/
/** 跨应用搬运：从某个应用里取内容放到另一个应用里。两种说法都常见——「从…填到…」和「填进…」。 */
const CROSS_APP = /(从.{1,16}(?:到|进|里|中))|(?:填进|填到|填在|粘贴到|复制到|导入到|导出到|搬到|移到|抄到|录入到)/
/** 模糊目标：没说是哪个控件，得看屏幕找。 */
const VAGUE = /(那个|那个东西|刚才|上面那个|左边|右边|中间那个|随便)/
/** 确定性短指令的开头：动作明确，目标单一，不需要推理。 */
const DETERMINISTIC = /^(?:帮我|请|麻烦你?|给我)?(?:打开|启动|关掉|关闭|最小化|最大化|切到|切换到|切回|点一下|点击|点开|按下|按一下|输入|打出|滚动|往下翻|往上翻|回到桌面|锁屏)/
/** 连接部位一旦出现，说明不止一个动作。 */
const CONNECTOR = /[并和跟]|、/

/** 超过这个长度，几乎都是「有条件的复合任务」，短指令不会这么长。 */
const LONG_UTTERANCE = 24
/** 确定性指令的宽松上限：再长就可能带条件了。 */
const SHORT_UTTERANCE = 16

function profile(lane: VoiceLane, thinking: VoiceTurnProfile['thinking'], reason: string): VoiceTurnProfile {
  return { lane, thinking, reason }
}

/**
 * 判定一句话该走哪条车道。
 *
 * - `plan` → thinking `medium`：复合、需要校验或跨应用，思考的收益远大于那 1~2s。
 * - `balanced` → thinking `minimal`：默认档。留一点推理余量，比 off 少犯「选错控件」的错，
 *   又不会像 medium 那样把首字推到几秒。
 * - `fast` → thinking `off`：动作和目标都明确的短指令，思考没有增量信息可用。
 */
export function classifyVoiceTurn(rawText: string): VoiceTurnProfile {
  const text = String(rawText ?? '').trim()
  if (!text) return profile('balanced', 'minimal', 'empty')

  if (BULK.test(text)) return profile('plan', 'medium', 'bulk')
  if (VERIFY.test(text)) return profile('plan', 'medium', 'verify')
  if (CONDITION.test(text)) return profile('plan', 'medium', 'condition')
  if (CROSS_APP.test(text)) return profile('plan', 'medium', 'cross_app')
  if (MULTI_STEP.test(text)) return profile('plan', 'medium', 'multi_step')
  if (text.length > LONG_UTTERANCE) return profile('plan', 'medium', 'long')
  if (VAGUE.test(text)) return profile('balanced', 'minimal', 'vague_target')
  if (CONNECTOR.test(text)) return profile('balanced', 'minimal', 'connector')
  if (DETERMINISTIC.test(text) && text.length <= SHORT_UTTERANCE) return profile('fast', 'off', 'deterministic_short')

  return profile('balanced', 'minimal', 'default')
}
