/**
 * Jet Hub 管理面 store（PLUGIN-001 / P4）。
 *
 * 数据全部来自插件自己的 RPC（经 `callJetHub` → `POST /api/jet-hub`）：
 *   - 渠道清单：`GET /api/plugins/:name/providers`（真源是插件注册进 ctx.llm 的路由，
 *     **不在前端硬编码** —— 上游增删渠道时硬编码那份会静默过期）；
 *   - 渠道状态：`provider.status { providers }` → 每个渠道的模型数/账号数/开关态；
 *   - 账号明细：`account.list {}`。
 *
 * ⚠️ 读操作一律 `refresh()` 而不是增量 patch：插件侧的状态会被**后台任务**改
 * （30 分钟一轮的凭据续期、启动首轮的目录预热、自动签到），本地增量维护必然与它分叉。
 *
 * ## 本文件是门面
 *
 * 原先 1333 行的实现已按主题拆到 `stores/jetHub/`：
 *
 * | 模块 | 内容 |
 * | --- | --- |
 * | `types.ts` | 21 个类型 + `EMPTY_STATUS` + `LOGIN_CAPABLE_PROVIDERS` + `JetHubData` |
 * | `context.ts` | `JET_HUB_INITIAL_DATA` + `run` / `refresh` / `loadProviders` / `refreshChatModels` |
 * | `core.ts` | 渠道、模型、排序、账号（29 个动作） |
 * | `session.ts` | 登录会话 + 徽标轮询（唯一持有闭包可变状态的两组） |
 * | `data.ts` | 用量、网关、积分、备份、opencode、签到、Cline、新人任务（21 个动作） |
 *
 * 这次不是「纯搬家」：闭包拆成 `create*Actions(ctx)` 工厂，动作体里 `set` / `get` /
 * `run` / `refresh` 的写法靠工厂顶部的解构保持不变，但每个动作都过了这一道。
 * 理由见文件头：`jetHubInitializer` 是一个 1037 行的闭包，不拆无法降低单文件体量。
 *
 * 组装顺序有依赖：`context` 先建（其余组都用它的 `run` / `refresh`），
 * 然后 `core`，再 `session` / `data`（它们不互相依赖）。
 */

import { create } from 'zustand'
import type { StateCreator } from 'zustand'

import { createContextActions, JET_HUB_INITIAL_DATA, type JetHubContext } from './jetHub/context'
import { createCoreActions } from './jetHub/core'
import { createSessionActions } from './jetHub/session'
import { createDataActions } from './jetHub/data'
import type { JetHubData, JetHubGet, JetHubSet } from './jetHub/types'

// ── 类型与常量 ────────────────────────────────────────────
// 已抽到 stores/jetHub/types.ts（体量棘轮）。外部消费者只需 JetHubAccount 与
// useJetHubStore，其余类型经这里 re-export 保持既有 import 路径可用。
export {
  EMPTY_STATUS,
  LOGIN_CAPABLE_PROVIDERS,
  type JetHubAccount,
  type JetHubBadgePreference,
  type JetHubBadgeReading,
  type JetHubClaimSummary,
  type JetHubCredits,
  type JetHubCreditsAccount,
  type JetHubData,
  type JetHubGatewayStatus,
  type JetHubImportResult,
  type JetHubLoginSession,
  type JetHubLoginStatus,
  type JetHubModel,
  type JetHubOnboarding,
  type JetHubOnboardingTask,
  type JetHubProviderRoute,
  type JetHubProviderStatus,
  type JetHubUsageChannel,
  type JetHubUsageTotals,
} from './jetHub/types'

const jetHubInitializer = (set: JetHubSet, get: JetHubGet) => {
  // 跨组共用动作（run / loadProviders / refresh / refreshChatModels）由 context 工厂产出。
  // 这里把同一组 set/get 传进去，动作体在两边完全一致。
  const contextActions = createContextActions(set, get)
  const ctx: JetHubContext = { set, get, ...contextActions }

  // 三组动作互不依赖，都只吃 ctx。
  const core = createCoreActions(ctx)
  const session = createSessionActions(ctx)
  const data = createDataActions(ctx)

  return {
    ...JET_HUB_INITIAL_DATA,
    ...contextActions,
    ...core,
    ...session,
    ...data,
  }
}

/** store 的完整形状（数据 + 动作），由初始化函数推导。 */
export type JetHubStore = JetHubData & ReturnType<typeof jetHubInitializer>

export const useJetHubStore = create<JetHubStore>()(
  // 自引用（Store 类型依赖 initializer 的返回值）无法用常规泛型表达，这里是唯一
  // 的收口点；视图侧不再有任何 cast，成员的增删/类型错位由 tsc 直接报。
  jetHubInitializer as unknown as StateCreator<JetHubStore>,
)
