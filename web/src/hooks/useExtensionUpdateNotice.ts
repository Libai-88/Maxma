/**
 * hooks/useExtensionUpdateNotice.ts — 自动更新结果的一次性提示。
 *
 * 自动更新跑在后端启动后 10 秒，前端那时可能还没连上 WS。结果落盘，
 * 这里在启动时读一次：有新结果就弹一条 toast，然后标已读。
 *
 * ## 只弹一次
 *
 * 弹完立刻 ack。否则每次刷新页面都会再弹同一句——那不是「通知」，
 * 是骚扰。后端写入新记录时会重置 seen，所以下一次真的更新还会弹。
 *
 * ## 什么该弹
 *
 * - 有 `updated`：明确说更新了什么（替换了可执行代码，用户必须知道）
 * - 有 `failed`：失败要报（但只在用户开了自动更新时才可能有）
 * - 只有 `available` 且没装：说「有 N 个可更新」，引导去看扩展页
 *
 * 纯 `skipped` 不弹：那是「我看了但没动」，弹出来只会让人以为出事了。
 */

import { useEffect } from 'react'

import { api } from '@/api'
import { showSuccess, showToast } from '@/lib/toast'

export function useExtensionUpdateNotice(): void {
  useEffect(() => {
    let cancelled = false

    void (async () => {
      try {
        const { log } = await api.getAutoUpdateResult()
        if (cancelled || !log || log.seen) return

        const updated = log.updated.length
        const failed = log.failed.length
        const available = log.available.length

        if (updated > 0) {
          const detail = log.updated.map((u) => `${u.id} ${u.from} → ${u.to}`).join('、')
          showSuccess(`已自动更新 ${updated} 个扩展：${detail}`, 8000)
        } else if (failed > 0) {
          const detail = log.failed.map((f) => `${f.id}：${f.reason}`).join('；')
          showToast(`扩展自动更新失败：${detail}`, 'error', 10000)
        } else if (available > 0) {
          showToast(`有 ${available} 个扩展可更新，去「工具与扩展」查看`, 'info', 6000)
        } else {
          // 检查过但没有任何可更新项：不打扰。
          await api.ackAutoUpdateResult()
          return
        }

        // 展示过就标已读。放在最后：前面的 toast 抛错也不该导致下次重复弹。
        await api.ackAutoUpdateResult()
      } catch {
        // 提示失败本身不该影响启动。
      }
    })()

    return () => {
      cancelled = true
    }
  }, [])
}
