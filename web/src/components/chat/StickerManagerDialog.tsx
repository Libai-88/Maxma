import { useEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { Download, ExternalLink, RefreshCw, Store, Trash2, Upload } from 'lucide-react'
import { openExternal } from '@/utils/env'
import {
  deleteStickerPack,
  downloadStickerPack,
  getStickerMarket,
  getStickerOnlineStatus,
  getStickerPacks,
  getStickerSettings,
  importStickerPack,
  installStickerMarketPack,
  saveStickerSettings,
  scanStickerPack,
  type StickerMarketPack,
} from '@/api/stickers'
import type { StickerOnlineMode, StickerOnlineStatus, StickerPack, StickerSettings } from '@/types/sticker'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { invalidateStickerIndex } from '@/utils/stickerUtils'

const SOURCE_LABEL: Record<string, string> = {
  bundled: '随包内置',
  builtin: '随包内置',
  user: '我的收藏',
  custom: '本地自建/缓存',
  legacy: '旧版迁移',
  remote: '远程市场',
}

const ONLINE_MODES: Array<{ value: StickerOnlineMode; label: string; hint: string }> = [
  { value: 'local', label: '纯离线', hint: '只用本地图库、零联网请求；图片来源选择本身不增加模型 Token' },
  { value: 'hybrid', label: '离线+在线（推荐）', hint: '本地优先挑好图，不足才在线搜并缓存；图片来源选择本身不增加模型 Token' },
  { value: 'online', label: '优先在线', hint: '优先搜在线新梗并自动缓存；模型自动发图仍需开启上方「AI 主动发表情」' },
]

/** 推荐一键补齐的多风格图库（覆盖日常、猫娘、动态抽象与猫鲸），id 来自官方 dsh-meme-packs 目录。 */
const RECOMMENDED_PACK_IDS = ['official-001', 'baise-maoniang', 'deepseek-chan-emotes', 'deepseek-maojing']

/** 国内访问 raw.githubusercontent.com 常慢/失败：预览缩略图优先走 jsDelivr 镜像，失败再回退原地址。 */
function mirrorPreviewUrl(url: string): string {
  const m = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(url)
  if (m) return `https://cdn.jsdelivr.net/gh/${m[1]}/${m[2]}@${m[3]}/${m[4]}`
  return url
}

function MarketPreview({ url, name }: { url: string; name: string }) {
  const [stage, setStage] = useState(0)
  if (!url || stage >= 2) {
    return (
      <div className="flex size-11 shrink-0 items-center justify-center rounded-md border border-border text-micro text-muted-foreground">
        {name.slice(0, 1) || '图'}
      </div>
    )
  }
  return (
    <img
      src={stage === 0 ? mirrorPreviewUrl(url) : url}
      alt={name}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setStage((s) => s + 1)}
      className="size-11 shrink-0 rounded-md border border-border object-contain"
    />
  )
}

export function StickerManagerDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [packs, setPacks] = useState<StickerPack[]>([])
  const [settings, setSettings] = useState<StickerSettings | null>(null)
  const [onlineStatus, setOnlineStatus] = useState<StickerOnlineStatus | null>(null)
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [budgetDraft, setBudgetDraft] = useState('0')
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  const [market, setMarket] = useState<StickerMarketPack[]>([])
  const [marketLoading, setMarketLoading] = useState(false)
  const [marketWarning, setMarketWarning] = useState('')
  const fileRef = useRef<HTMLInputElement | null>(null)

  const reloadOnlineStatus = async () => {
    try {
      const res = await getStickerOnlineStatus()
      if (res.status) setOnlineStatus(res.status)
    } catch {
      /* 状态查询失败不阻塞管理面板 */
    }
  }

  const reloadPacks = async () => {
    const [packsRes, settingsRes] = await Promise.all([getStickerPacks(), getStickerSettings()])
    setPacks(packsRes.packs ?? [])
    if (settingsRes.settings) {
      setSettings(settingsRes.settings)
      setApiKeyDraft(settingsRes.settings.onlineApiKey ?? '')
      setBudgetDraft(String(settingsRes.settings.onlineDailyBudget ?? 0))
    }
    invalidateStickerIndex()
  }

  const loadMarket = async (refresh = false) => {
    setMarketLoading(true)
    setMarketWarning('')
    try {
      const res = await getStickerMarket(refresh)
      setMarket(res.packs ?? [])
      if (!res.ok && res.warning) setMarketWarning(res.warning)
    } catch (err) {
      setMarketWarning(err instanceof Error ? err.message : '市场目录加载失败')
    } finally {
      setMarketLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    void Promise.allSettled([
      getStickerPacks(),
      getStickerSettings(),
      getStickerOnlineStatus(),
    ])
      .then(([packsRes, settingsRes, statusRes]) => {
        if (cancelled) return
        if (packsRes.status === 'fulfilled') setPacks(packsRes.value.packs ?? [])
        if (settingsRes.status === 'fulfilled') {
          const s = settingsRes.value.settings
          setSettings(s)
          setApiKeyDraft(s.onlineApiKey ?? '')
          setBudgetDraft(String(s.onlineDailyBudget ?? 0))
        }
        if (statusRes.status === 'fulfilled') setOnlineStatus(statusRes.value.status)
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    // 打开自动拉取市场目录（走后端缓存不强制刷新）与在线用量状态，不再要求用户手动点「刷新市场」
    void loadMarket(false)
    void reloadOnlineStatus()
    return () => { cancelled = true }
  }, [open])

  const persist = async (patch: Partial<StickerSettings>): Promise<boolean> => {
    if (!settings) return false
    const previous = settings
    const next = { ...settings, ...patch }
    setSettings(next)
    try {
      const res = await saveStickerSettings(patch)
      if (res.settings) setSettings(res.settings)
      setNotice('已保存')
      invalidateStickerIndex()
      void reloadOnlineStatus()
      return true
    } catch (err) {
      setSettings(previous)
      setNotice(err instanceof Error ? err.message : '保存失败')
      return false
    }
  }

  const togglePack = async (pack: StickerPack) => {
    if (!settings) return
    const wasEnabled = settings.enabledPacks.includes(pack.id)
    const enabled = wasEnabled
      ? settings.enabledPacks.filter((id) => id !== pack.id)
      : [...settings.enabledPacks, pack.id]
    if (enabled.length === 0) {
      setNotice('至少保留一个启用图库')
      return
    }
    setPacks((prev) => prev.map((p) => p.id === pack.id ? { ...p, enabled: enabled.includes(pack.id) } : p))
    const nextPackId = settings.packId === pack.id && !enabled.includes(pack.id)
      ? enabled[0]!
      : settings.packId
    const saved = await persist({ enabledPacks: enabled, packId: nextPackId })
    if (!saved) {
      setPacks((prev) => prev.map((p) => p.id === pack.id ? { ...p, enabled: wasEnabled } : p))
    }
  }

  const scan = async (pack: StickerPack) => {
    setBusy(pack.id)
    setNotice('')
    try {
      const res = await scanStickerPack(pack.id)
      if (res.pack) setPacks((prev) => prev.map((p) => p.id === pack.id ? res.pack! : p))
      invalidateStickerIndex()
      setNotice(`已扫描 ${pack.name}`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '扫描失败')
    } finally {
      setBusy('')
    }
  }

  const install = async (pack: StickerMarketPack) => {
    setBusy(pack.id)
    setNotice('')
    try {
      const res = await installStickerMarketPack(pack.id)
      await reloadPacks()
      setMarket((prev) => prev.map((p) => p.id === pack.id ? { ...p, installed: true, installedVersion: p.version } : p))
      setNotice(`已安装 ${pack.name}（${res.total} 张）`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '安装失败')
    } finally {
      setBusy('')
    }
  }

  const installRecommended = async () => {
    let targets = RECOMMENDED_PACK_IDS
      .map((id) => market.find((m) => m.id === id))
      .filter((m): m is StickerMarketPack => Boolean(m && !m.installed))
    if (targets.length === 0) {
      targets = market.filter((m) => !m.installed).slice(0, 3)
    }
    if (targets.length === 0) {
      setNotice('推荐图库已全部安装')
      return
    }
    setNotice('')
    let okCount = 0
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i]!
      setBusy(target.id)
      setNotice(`正在安装推荐图库 ${i + 1}/${targets.length}：${target.name}…`)
      try {
        await installStickerMarketPack(target.id)
        okCount++
        setMarket((prev) => prev.map((p) => p.id === target.id ? { ...p, installed: true, installedVersion: p.version } : p))
      } catch (err) {
        setNotice(`「${target.name}」安装失败：${err instanceof Error ? err.message : '网络错误'}，继续处理其余图库`)
      }
    }
    await reloadPacks().catch(() => {})
    setBusy('')
    setNotice(`推荐图库安装完成：成功 ${okCount}/${targets.length} 个，已自动启用并加入本地检索`)
  }

  const importFile = async (file: File | null) => {
    if (!file) return
    setBusy('import')
    setNotice('')
    try {
      const res = await importStickerPack(file)
      await reloadPacks()
      setNotice(`已导入 ${res.id}（${res.total} 张）`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '导入失败')
    } finally {
      setBusy('')
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const exportPack = async (pack: StickerPack) => {
    setBusy(`export-${pack.id}`)
    try {
      await downloadStickerPack(pack.id)
      setNotice(`已导出 ${pack.name}`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '导出失败')
    } finally {
      setBusy('')
    }
  }

  const removePack = async (pack: StickerPack) => {
    const label = pack.id === 'maxma_online_cache' ? '在线缓存图库（清理已下载的在线梗图）' : `远程图库「${pack.name}」`
    if (!(await confirmAction({ message: `删除${label}？图片会从本机移除。`, danger: true, confirmText: '删除' }))) return
    setBusy(`delete-${pack.id}`)
    try {
      await deleteStickerPack(pack.id)
      await reloadPacks()
      setNotice(`已删除 ${pack.name}`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '删除失败')
    } finally {
      setBusy('')
    }
  }

  const activeMode = onlineStatus?.mode ?? settings?.onlineMode ?? 'hybrid'
  const activeModeHint = ONLINE_MODES.find((m) => m.value === activeMode)?.hint ?? ''

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>表情图库管理</DialogTitle>
          <DialogDescription>
            本地图库离线秒出；在线梗图搜到后自动存进「在线缓存」图库，越用越懂你的口味，断网也能发。
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <p className="py-8 text-center text-xs text-muted-foreground">加载图库…</p>
        ) : (
          <div className="grid max-h-[65vh] grid-cols-[minmax(0,1fr)] gap-4 overflow-x-hidden overflow-y-auto pr-1">
            {settings && (
              <section className={cn('min-w-0 space-y-2.5 rounded-xl border p-3 transition-colors duration-200', settings.promptEnabled ? 'border-link/40 bg-primary/5' : 'border-border bg-surface')}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold">AI 主动发表情</h3>
                    <span className={cn('rounded-full px-2 py-0.5 text-micro font-medium', settings.promptEnabled ? 'bg-primary/10 text-link' : 'bg-muted text-muted-foreground')}>
                      {settings.promptEnabled ? '极省 Token 档' : '0 Token 注入 · 纯手动'}
                    </span>
                  </div>
                  <Switch checked={settings.promptEnabled} onCheckedChange={(v) => void persist({ promptEnabled: v })} aria-label="AI 主动发表情开关" />
                </div>
                <p className="text-micro leading-relaxed text-muted-foreground">
                  {settings.promptEnabled
                    ? '专属提示词仅约 47 字，直写 [表情: 短语] 本地解析出图、免工具往返；只留 1 个精简 send_meme 兜底（261 字符），meme_list/meme_manage 按需加载。'
                    : '表情工具不注册、专属提示词 0 注入、正文解析 0 联网。手动发图与气泡表情照常可用，不花模型 Token。'}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="xs"
                    variant={!settings.promptEnabled && activeMode === 'local' ? 'secondary' : 'outline'}
                    disabled={!settings.promptEnabled && activeMode === 'local'}
                    onClick={() => void persist({ promptEnabled: false, onlineMode: 'local' })}
                  >
                    一键 0 Token 纯手动
                  </Button>
                  <Button
                    size="xs"
                    variant={settings.promptEnabled && activeMode === 'hybrid' ? 'secondary' : 'outline'}
                    disabled={settings.promptEnabled && activeMode === 'hybrid'}
                    onClick={() => void persist({ promptEnabled: true, onlineMode: 'hybrid' })}
                  >
                    恢复极省混合模式
                  </Button>
                </div>
                <p className="text-micro text-muted-foreground">开关在新开会话后生效（避免改当前会话工具表/提示词打穿 KV 前缀缓存反而多扣费）；人格文件自带的台词设定不强行篡改。</p>
              </section>
            )}
            {settings && (
              <section className="min-w-0 space-y-2.5 rounded-xl border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-medium">表情来源模式（不增加模型 Token）</h3>
                  {onlineStatus && (
                    <span className="text-micro text-muted-foreground">
                      今日在线 {onlineStatus.quota.used}/{onlineStatus.quota.budget}（剩 {onlineStatus.quota.remaining}） · 已缓存 {onlineStatus.cacheCount} 张
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ONLINE_MODES.map((m) => (
                    <Button
                      key={m.value}
                      size="xs"
                      variant={activeMode === m.value ? 'secondary' : 'ghost'}
                      onClick={() => void persist({ onlineMode: m.value })}
                    >
                      {m.label}
                    </Button>
                  ))}
                </div>
                <p className="text-micro text-muted-foreground">{activeModeHint}</p>

                {activeMode !== 'local' && (
                  <div className="grid gap-2 pt-1 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-micro text-muted-foreground" htmlFor="meme-api-key">memecub API Key（选填，免 Key 也能用）</label>
                      <div className="flex items-center gap-1.5">
                        <input
                          id="meme-api-key"
                          type="password"
                          autoComplete="off"
                          value={apiKeyDraft}
                          onChange={(e) => setApiKeyDraft(e.target.value)}
                          placeholder="留空使用免 Key 通道"
                          className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                        />
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={apiKeyDraft === (settings.onlineApiKey ?? '')}
                          onClick={() => void persist({ onlineApiKey: apiKeyDraft.trim() })}
                        >
                          保存
                        </Button>
                      </div>
                    </div>
                    <div className="space-y-1">
                      <label className="text-micro text-muted-foreground" htmlFor="meme-daily-budget">每日在线搜索上限（0 = 自动）</label>
                      <div className="flex items-center gap-1.5">
                        <input
                          id="meme-daily-budget"
                          type="number"
                          min={0}
                          max={10000}
                          value={budgetDraft}
                          onChange={(e) => setBudgetDraft(e.target.value)}
                          onBlur={() => {
                            const n = Math.max(0, Math.min(10000, Math.floor(Number(budgetDraft) || 0)))
                            setBudgetDraft(String(n))
                            if (n !== (settings.onlineDailyBudget ?? 0)) void persist({ onlineDailyBudget: n })
                          }}
                          className="w-20 rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                        />
                        <Button
                          size="xs"
                          variant="link"
                          className="h-auto p-0 text-micro"
                          onClick={() => openExternal('https://memecub.com/')}
                        >
                          <ExternalLink className="mr-1 size-3" />免费领 Key
                        </Button>
                        <span className="whitespace-nowrap text-micro text-muted-foreground">
                          {onlineStatus?.hasApiKey ? '已配置 Key（默认 150 次/天）' : '免 Key（默认 18 次/天）'}
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </section>
            )}

            <section>
              <h3 className="mb-2 text-xs font-medium text-muted-foreground">本地图库</h3>
              <div className="space-y-1.5">
                {packs.map((pack) => {
                  const enabled = settings?.enabledPacks.includes(pack.id) ?? pack.enabled
                  const active = settings?.packId === pack.id
                  return (
                    <div key={pack.id} className={cn('flex items-center gap-3 rounded-lg border border-border px-3 py-2', active && 'border-link/40 bg-primary/5')}>
                      <Switch
                        checked={enabled}
                        onCheckedChange={() => void togglePack(pack)}
                        aria-label={`启用 ${pack.name}`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">{pack.name}</span>
                          {active && <span className="rounded-sm bg-primary/10 px-1.5 py-0.5 text-caption text-link">默认</span>}
                        </div>
                        <p className="truncate text-micro text-muted-foreground">
                          {pack.count} 张 · {pack.id === 'maxma_online_cache' ? '在线自动缓存' : (SOURCE_LABEL[pack.source ?? ''] ?? pack.source)} · {pack.id}
                          {pack.license ? ` · ${pack.license}` : ''}
                        </p>
                      </div>
                      {!active && enabled && (
                        <Button size="xs" variant="ghost" onClick={() => void persist({ packId: pack.id })}>设为默认</Button>
                      )}
                      {pack.source !== 'bundled' && pack.source !== 'builtin' && (
                        <Button size="icon-sm" variant="ghost" disabled={busy === pack.id} onClick={() => void scan(pack)} aria-label={`重新扫描 ${pack.name}`}>
                          <RefreshCw className={cn(busy === pack.id && 'animate-spin')} />
                        </Button>
                      )}
                      <Button size="icon-sm" variant="ghost" disabled={busy === `export-${pack.id}`} onClick={() => void exportPack(pack)} aria-label={`导出 ${pack.name}`}>
                        <Download />
                      </Button>
                      {(pack.source === 'remote' || pack.id === 'maxma_online_cache') && (
                        <Button size="icon-sm" variant="ghost" disabled={busy === `delete-${pack.id}`} onClick={() => void removePack(pack)} aria-label={`删除 ${pack.name}`}>
                          <Trash2 />
                        </Button>
                      )}
                    </div>
                  )
                })}
              </div>
            </section>

            <section className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-medium text-muted-foreground">图库市场（安装即自动启用）</h3>
                <div className="flex items-center gap-1">
                  <Button size="xs" variant="ghost" disabled={busy === 'import'} onClick={() => fileRef.current?.click()}>
                    <Upload className="mr-1 size-3" />导入 ZIP
                  </Button>
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={marketLoading || Boolean(busy)}
                    onClick={() => void installRecommended()}
                  >
                    一键推荐图库
                  </Button>
                  <Button size="xs" variant="ghost" disabled={marketLoading} onClick={() => void loadMarket(true)}>
                    <Store className="mr-1 size-3" />{marketLoading ? '加载中…' : '刷新市场'}
                  </Button>
                </div>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                onChange={(e) => void importFile(e.target.files?.[0] ?? null)}
              />
              {marketWarning && <p className="text-xs text-muted-foreground">{marketWarning}</p>}
              {market.length > 0 && (
                <p className="text-micro text-muted-foreground">安装图库会立刻加入本地混合检索与在线候选来源。许可证与来源由目录声明（部分仅限非商业用途），不会执行图库内脚本。</p>
              )}
              {marketLoading && market.length === 0 ? (
                <p className="text-micro text-muted-foreground">正在拉取在线图库目录…</p>
              ) : market.length > 0 ? (
                <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5 rounded-lg border border-border p-2">
                  {market.map((entry) => (
                    <div key={entry.id} className="flex min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/40">
                      <div className="shrink-0"><MarketPreview url={entry.preview} name={entry.name} /></div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium">{entry.name} <span className="text-muted-foreground">v{entry.version || '?'}</span></p>
                        <p className="truncate text-micro text-muted-foreground">
                          {entry.count || '?'} 张 · {entry.maintainer || '未知作者'} · {entry.license || '许可证未声明'} · {entry.description || entry.id}
                        </p>
                        {entry.homepage ? (
                          <button
                            type="button"
                            className="mt-0.5 inline-flex items-center text-micro text-link/80 hover:underline"
                            onClick={() => openExternal(entry.homepage)}
                            aria-label={`打开 ${entry.name} 的来源`}
                          >
                            <ExternalLink className="mr-1 size-3" />来源
                          </button>
                        ) : (
                          <span className="mt-0.5 inline-flex items-center text-micro text-muted-foreground">来源未提供</span>
                        )}
                      </div>
                      <Button
                        className="shrink-0"
                        size="xs"
                        variant={entry.installed ? 'ghost' : 'secondary'}
                        disabled={busy === entry.id || entry.installed || Boolean(busy && busy !== entry.id)}
                        onClick={() => void install(entry)}
                      >
                        {entry.installed ? '已安装' : busy === entry.id ? '安装中' : '安装'}
                      </Button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-micro text-muted-foreground">市场目录暂未加载成功，点「刷新市场」重试。</p>
              )}
            </section>

            {settings && (
              <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
                <h3 className="text-xs font-medium text-muted-foreground">发送与显示</h3>
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>点击表情直接发送</span>
                  <Switch checked={settings.pickerSendOnClick} onCheckedChange={(v) => void persist({ pickerSendOnClick: v })} />
                </label>
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>布局</span>
                  <select
                    value={settings.layoutMode}
                    onChange={(e) => void persist({ layoutMode: e.target.value as StickerSettings['layoutMode'] })}
                    className="rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                  >
                    <option value="inline">行内</option>
                    <option value="stacked">独立成行</option>
                  </select>
                </label>
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>主动发图频率{settings.promptEnabled ? '' : '（AI 开启后生效）'}</span>
                  <select
                    value={settings.sendGear}
                    disabled={!settings.promptEnabled}
                    onChange={(e) => void persist({ sendGear: e.target.value as StickerSettings['sendGear'] })}
                    className="rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                  >
                    <option value="auto">自动</option>
                    <option value="active">积极</option>
                    <option value="always">每轮</option>
                    <option value="off">关闭</option>
                  </select>
                </label>
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>发送形式</span>
                  <select
                    value={settings.sendMode}
                    onChange={(e) => void persist({ sendMode: e.target.value as StickerSettings['sendMode'] })}
                    className="rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                  >
                    <option value="auto">自动</option>
                    <option value="image">图片</option>
                    <option value="text">纯文字描述</option>
                  </select>
                </label>
              </section>
            )}

            {notice && <p className="text-xs text-muted-foreground">{notice}</p>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
