/**
 * components/jetHub/BackupPanel.tsx — 备份 / 迁移面板。
 *
 * 从 `views/JetHubView.tsx` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * `pendingImport`（选好文件但未确认）只在本面板用，随面板下沉。
 * `backupStatus` / `backupBusy` / `backupWarnings` / `backupResult` 留在 store：
 * 它们由 `loadBackupStatus` / `exportBackup` / `importBackup` 写，
 * 且导出前确认框也要读 `backupStatus`。
 *
 * ⚠️ 两条与原实现一致、不可丢的事实：
 *   1. 导出文件含**明文凭据**，所以导出前必须二次确认。
 *   2. 导入是**整体替换**不是合并，所以导入前必须二次确认并报出将被替换的账号数。
 */

import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { toErrorMessage } from '@/utils/error'
import { KVList, WarnBanner } from '@/components/jetHub/primitives'
import type { JetHubStore } from '@/stores/jetHub'

export function BackupPanel({
  store,
  guard,
  onNotice,
}: {
  store: JetHubStore
  guard: (label: string, task: () => Promise<unknown>) => Promise<void>
  onNotice: (message: string) => void
}) {
  const [pendingImport, setPendingImport] = useState<Record<string, unknown> | null>(null)

  // 面板是「点了才出现」的，挂载即读取——等价于原来 toggle 里的 `if (next) load()`。
  useEffect(() => {
    void guard('读取备份状态', () => store.loadBackupStatus())
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function doExportBackup() {
    const status = store.backupStatus
    const ok = await confirmAction({
      title: '导出备份',
      message:
        `即将导出${status ? ` ${status.accounts} 个` : ''}账号的完整快照。\n\n` +
        '⚠️ 文件里包含**明文凭据**（令牌 / refresh token），任何拿到它的人都能直接使用这些账号，' +
        '请只保存在可信位置，不要提交到仓库或发给别人。',
      confirmText: '导出',
      danger: true,
    })
    if (!ok) return
    await guard('导出备份', async () => {
      const payload = await store.exportBackup()
      const text = JSON.stringify(payload, null, 2)
      const blob = new Blob([text], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const stamp = new Date().toISOString().slice(0, 10)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `jet-hub-backup-${stamp}.json`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      onNotice(`已导出备份（${store.backupWarnings?.length ? `${store.backupWarnings.length} 条提示，见下方` : '无异常'}）`)
    })
  }

  async function onBackupFile(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.target
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text())
      if (!store.looksLikeBackup(parsed)) {
        onNotice('这个文件不是 Jet Hub 备份（缺少 format/accounts 字段），已拒绝导入')
        return
      }
      setPendingImport(parsed)
      onNotice(`已读取 ${file.name}，确认后才会写入`)
    } catch (e) {
      onNotice(`读取失败：${toErrorMessage(e)}`)
    }
  }

  async function doImportBackup() {
    if (!pendingImport) return
    const status = store.backupStatus
    const ok = await confirmAction({
      title: '导入备份',
      message:
        '⚠️ 导入是**整体替换**，不是合并：当前账号池会被快照里的内容取代' +
        `${status ? `（当前 ${status.accounts} 个账号将被替换）` : ''}。\n\n` +
        '凭据与模型黑名单都会一并还原。此操作不可撤销。',
      confirmText: '导入',
      danger: true,
    })
    if (!ok) return
    await guard('导入备份', async () => {
      const result = await store.importBackup(pendingImport)
      setPendingImport(null)
      onNotice(
        result
          ? `导入完成：凭据 ${result.credentialsImported} 条、账号 ${result.accountsImported} 个` +
              `${Array.isArray(result.skipped) && result.skipped.length ? `，跳过 ${result.skipped.length}` : ''}${result.expiredAccounts ? `，已过期 ${result.expiredAccounts}` : ''}` +
              `${result.missingCredentials ? `，缺凭据 ${result.missingCredentials}` : ''}`
          : '导入完成',
      )
    })
  }

  return (
    <section className="border-t border-[var(--nd-rule)] pt-5">
      <div className="mb-3">
        <h2 className="nd-section-title">备份 / 迁移</h2>
        <span className="font-mono text-micro text-muted-foreground">账号池 + 凭据 + 模型黑名单的快照</span>
      </div>
      <KVList items={[
        ['当前账号', `${store.backupStatus?.accounts ?? '—'} 个`],
        ['其中无有效期', `${store.backupStatus?.withoutExpiry ?? '—'} 个（多为版本切换后自动恢复的产物）`],
      ]} />
      <WarnBanner><strong>导出文件包含明文凭据</strong>（令牌 / refresh token）。任何拿到它的人都能直接使用这些账号 —— 只保存在可信位置，不要提交到仓库或转发。</WarnBanner>
      <WarnBanner><strong>导入是整体替换，不是合并</strong>。插件当前的导入接口没有 merge 模式，替换后当前账号池会被快照内容完全取代，且不可撤销。</WarnBanner>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={Boolean(store.backupBusy)} onClick={() => void doExportBackup()}>
          {store.backupBusy ? '处理中…' : '导出备份'}
        </Button>
        <label className="inline-flex h-9 cursor-pointer items-center border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-3 text-ui text-foreground">
          选择备份文件
          <input type="file" accept="application/json,.json" className="hidden" onChange={(e) => void onBackupFile(e)} />
        </label>
        <Button size="sm" variant="destructive" disabled={!pendingImport || Boolean(store.backupBusy)} onClick={() => void doImportBackup()}>
          {pendingImport ? '导入（整体替换）' : '导入（先选文件）'}
        </Button>
      </div>
      {pendingImport && <p className="mt-2 font-mono text-micro text-muted-foreground">已读取备份文件，等待确认。</p>}
      {store.backupWarnings?.length > 0 && (
        <KVList items={store.backupWarnings.map((w, idx) => [`导出提示 ${idx + 1}`, w] as [string, string])} />
      )}
      {store.backupResult && (
        <KVList items={[
          ['凭据导入', String(store.backupResult.credentialsImported ?? '—')],
          ['账号导入', String(store.backupResult.accountsImported ?? '—')],
          ['跳过', String(Array.isArray(store.backupResult.skipped) ? store.backupResult.skipped.length : (store.backupResult.skipped ?? 0))],
          ['已过期', String(store.backupResult.expiredAccounts ?? '—')],
          ['缺凭据', String(store.backupResult.missingCredentials ?? '—')],
        ]} />
      )}
    </section>
  )
}
