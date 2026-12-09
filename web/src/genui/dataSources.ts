/**
 * genui/dataSources.ts — 生成式 UI 的 Query 工具面。
 *
 * ## 为什么这层存在
 *
 * OpenUI 的 `Query("tool_name", args, defaults)` 让模型**只写连线**：它说
 * 「调 activity_stats 拿统计」，运行时在浏览器里直接调，**不再经过模型**。
 * 这是整套方案的核心价值——生成一次 UI，之后的刷新/筛选都不烧 token。
 *
 * ## 边界（安全关键）
 *
 * 模型只能从本文件的 `genUiTools` 里挑工具名。每个工具都写死了一个
 * Maxma 自己的只读端点，**不接受任意 URL**：
 *
 *   - 没有 `fetch(userSuppliedUrl)` 这种形状；
 *   - 参数只用于查询串（limit / category），且逐个校验类型与上限；
 *   - 全部是 GET 只读，没有 Mutation 侧写入口（spike 不开放写入）。
 *
 * 如果将来要加写操作，必须走 `providers`/`artifacts` 已有的审批链路，
 * 不能在这里加一个「模型可调用的 POST」。
 */
import { api } from '@/api'
import { createLogger } from '@/utils/logger'
import type { ActivityRecord, ActivityStatsResponse } from '@/types'

const log = createLogger('genui-data')

/** 工具描述：`Renderer.prompt` 需要它，模型据此知道有哪些数据可查。 */
export interface GenUiToolSpec {
  name: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown> }
  outputSchema: { type: 'object'; properties: Record<string, unknown> }
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(Math.max(Math.floor(n), min), max)
}

/**
 * 工具清单。`outputSchema` 同时是给模型的形状说明——写得越具体，
 * 模型越知道该把 `Query(...)` 的默认值写成什么形状。
 */
export const genUiTools: GenUiToolSpec[] = [
  {
    name: 'activity_stats',
    description: '当前活动统计：记录总数、按类别计数、启动时间与运行时长。',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: {
      type: 'object',
      properties: {
        total: { type: 'number' },
        by_category: { type: 'object' },
        uptime_seconds: { type: 'number' },
      },
    },
  },
  {
    name: 'activity_recent',
    description: '最近的活动记录列表，可按类别过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', minimum: 1, maximum: 100 },
      },
    },
    outputSchema: {
      type: 'object',
      properties: {
        records: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              timestamp: { type: 'number' },
              category: { type: 'string' },
              event_type: { type: 'string' },
              message: { type: 'string' },
            },
          },
        },
        total: { type: 'number' },
      },
    },
  },
  {
    name: 'provider_list',
    description: '已配置的模型渠道列表（不含密钥）。',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: {
      type: 'object',
      properties: {
        providers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              enabled: { type: 'boolean' },
            },
          },
        },
      },
    },
  },
  {
    name: 'llm_usage',
    description: '模型用量汇总与最近调用记录。',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'number', minimum: 1, maximum: 90 },
      },
    },
    outputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'object' },
        recent_calls: { type: 'array' },
      },
    },
  },
]

/**
 * 工具实现。键名必须与 `genUiTools[].name` 一致——`Renderer` 按名字查表。
 *
 * 每个实现都只调本仓已有的 `api.*` 封装（它自带 token、超时、错误归一），
 * 不自己拼 fetch，避免漏掉鉴权头或绕过统一错误处理。
 */
export const genUiToolProvider: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {
  activity_stats: async () => {
    return await api.getActivityStats()
  },

  activity_recent: async (args) => {
    const limit = clampInt(args.limit, 20, 1, 100)
    // `api.getActivityRecent` 只接 limit（category 过滤在后端存在，但前端封装
    // 没暴露）。这里不自己拼 URL——绕过统一封装就会漏掉 token 与错误归一。
    return await api.getActivityRecent(limit)
  },

  provider_list: async () => {
    const res = await api.listProviders()
    // 只回展示所需字段：模型不需要、也不该看到 base_url/密钥形状。
    return {
      providers: (res.providers ?? []).map((p) => ({
        id: p.id,
        label: p.label ?? p.id,
        enabled: p.enabled !== false,
      })),
    }
  },

  llm_usage: async (args) => {
    // `getLlmUsage` 的窗口单位是秒，不是天。模型写 `days` 更自然，这里换算。
    const days = clampInt(args.days, 7, 1, 90)
    return await api.getLlmUsage({ windowSeconds: days * 86_400 })
  },
}

/**
 * 把工具清单转成 OpenUI 的 prompt 片段。
 *
 * `library.prompt({ tools })` 需要 `string | ToolSpec` 形状，这里的
 * `outputSchema` 会被写进提示词，模型据此知道 `Query` 返回什么、怎么取值。
 */
export function genUiToolPromptSpecs(): Array<{
  name: string
  description: string
  inputSchema: GenUiToolSpec['inputSchema']
  outputSchema: GenUiToolSpec['outputSchema']
}> {
  return genUiTools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    outputSchema: t.outputSchema,
  }))
}

/** 便于排错：把一次查询的结果规模记进日志，不打印内容。 */
export function logQueryResult(name: string, value: unknown): void {
  const size = Array.isArray(value)
    ? `${value.length} items`
    : value && typeof value === 'object'
      ? `${Object.keys(value as Record<string, unknown>).length} keys`
      : typeof value
  log.info(`[query] ${name} -> ${size}`)
}

export type { ActivityRecord, ActivityStatsResponse }
