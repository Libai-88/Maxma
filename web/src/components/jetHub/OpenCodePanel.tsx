/**
 * components/jetHub/OpenCodePanel.tsx — OpenCode 手动粘贴 API key 区。
 *
 * 从 `views/JetHubView.tsx` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 只承载「粘贴 key + 备注名 + 添加账号」这一块：两个输入 state 与一个动作
 * 全部自包含，父组件因此少 2 个 state。
 *
 * **不包含**代理编辑（它嵌在账号列表每一行里）与「添加匿名通道」按钮
 * （在面板头）。那两处与账号行的动作按钮同排，抽出去会让 props 比原地代码还长。
 */

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { JetHubStore } from '@/stores/jetHub'

export function OpenCodePanel({
  store,
  guard,
  onNotice,
}: {
  store: JetHubStore
  guard: (label: string, task: () => Promise<unknown>) => Promise<void>
  onNotice: (message: string) => void
}) {
  const [apiKey, setApiKey] = useState('')
  const [nickname, setNickname] = useState('')

  async function submit() {
    const key = apiKey.trim()
    if (!key) {
      onNotice('请先粘贴 API key（sk- 开头）')
      return
    }
    await guard('添加 OpenCode 账号', async () => {
      const res = (await store.addOpencodeAccount(key, nickname)) as { accountId: string; existed: boolean }
      onNotice(
        res?.existed
          ? `该 key 已存在，复用账号 ${res.accountId}（同一份额度，不会变成两个桶）`
          : `已添加账号 ${res?.accountId}`,
      )
    })
  }

  return (
    <div className="border-t border-[var(--nd-rule)] pt-4">
      <div className="flex flex-wrap gap-2">
        <Input aria-label="API key" type="password" value={apiKey} placeholder="粘贴 API key（sk- 开头，20 位以上）" onChange={(e) => setApiKey(e.target.value)} className="max-w-xs" />
        <Input aria-label="账号备注名" value={nickname} placeholder="备注名（可选）" onChange={(e) => setNickname(e.target.value)} className="max-w-[160px]" />
        <Button size="sm" disabled={store.pending === 'opencode:add'} onClick={() => void submit()}>添加账号</Button>
      </div>
      <p className="mt-2 font-mono text-micro text-muted-foreground">
        key 在 <a href="https://opencode.ai/console/account" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">opencode.ai/console/account</a> 生成。
        <strong>同一个 key 重复添加会复用同一账号</strong>（不会变成两个额度桶）。手动粘贴的 key 没有续期概念，插件如实标为不可续期。
      </p>
      <p className="mt-1 font-mono text-micro text-muted-foreground">
        匿名通道按<strong>出口 IP</strong> 限额：换 key、换指纹都<strong>不</strong>增加配额，指纹分离只用于防关联。要多份额度得给不同匿名通道配不同代理。
      </p>
    </div>
  )
}
