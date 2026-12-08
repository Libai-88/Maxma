/**
 * components/jetHub/GatewayPanel.tsx — 本机 OpenAI 网关面板。
 *
 * 从 `views/JetHubView.tsx` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 面板状态（gateway / gatewayConfigEnabled / gatewayLoading）留在 store：
 * 它会被 `refresh()` 之外的路径改（`setGatewayEnabled` 立即回写），
 * 且页头按钮的 active 态也读它。所以这里只做展示与两个动作调用。
 */

import { useEffect } from 'react'

import { Button } from '@/components/ui/button'
import { KVList } from '@/components/jetHub/primitives'
import type { JetHubStore } from '@/stores/jetHub'

export function GatewayPanel({
  store,
  guard,
  onNotice,
}: {
  store: JetHubStore
  guard: (label: string, task: () => Promise<unknown>) => Promise<void>
  onNotice: (message: string) => void
}) {
  // 面板是「点了才出现」的，挂载即读取——等价于原来 toggle 里的 `if (next) load()`。
  useEffect(() => {
    void guard('读取网关状态', () => store.loadGateway())
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function toggleGatewayEnabled() {
    const next = !store.gatewayConfigEnabled
    await guard(next ? '启用本机网关' : '停用本机网关', async () => {
      await store.setGatewayEnabled(next)
      onNotice(`${next ? '已启用' : '已停用'}本机网关（需重启后端生效）`)
    })
  }

  return (
    <section className="border-t border-[var(--nd-rule)] pt-5">
      <div className="mb-3">
        <h2 className="nd-section-title">本机 OpenAI 网关</h2>
        <span className="font-mono text-micro text-muted-foreground">让其它客户端复用已登录账号</span>
      </div>
      {store.gatewayLoading ? (
        <p className="text-meta text-muted-foreground">读取中…</p>
      ) : store.gateway ? (
        <>
          <KVList items={[
            ['Maxma 设置', store.gatewayConfigEnabled ? '已启用（重启后生效）' : '已停用'],
            ['插件运行时', store.gateway.running ? '运行中' : '未监听'],
            ['监听地址', store.gateway.address || '（未监听）'],
            ['访问密钥', store.gateway.apiKey ? '已生成（在插件侧）' : '（未生成）'],
            ['可选模型', `${store.gateway.models?.length ?? 0} 个`],
          ]} />
          {store.gateway.blockedByEnv && (
            <p className="mt-2 border-l-2 border-[var(--nd-rule-strong)] py-2 pl-3 text-meta text-muted-foreground">
              插件报告「已被环境变量停用」。Maxma 在装配插件时按上面的设置注入网关开关 —— 所以在这里启用后需要<strong>重启后端</strong>，插件才会真正开始监听端口。
            </p>
          )}
          <div className="mt-3 flex gap-2">
            <Button size="sm" variant="outline" disabled={store.pending === 'gateway'} onClick={() => void toggleGatewayEnabled()}>
              {store.gatewayConfigEnabled ? '停用网关' : '启用网关'}
            </Button>
          </div>
        </>
      ) : null}
    </section>
  )
}
