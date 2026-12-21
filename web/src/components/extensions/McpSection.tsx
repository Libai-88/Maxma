/**
 * components/extensions/McpSection.tsx - MCP 服务器 CRUD(列表 / 表单 / 启停 / 测试 / 删除)。
 *
 * 从 `views/ExtensionView.tsx` 抽出(体量棘轮)。**逻辑未改**,只是搬家。
 *
 * 自包含:17 个 state 与 8 个动作全部只在本组件内使用,不接收任何 props。
 */

import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { api } from '@/api'
import type { MCPServerConfig, MCPServerCreateBody, DiscoveredServer } from '@/types'
import { McpMarket } from '@/components/mcp/McpMarket'
import { emptyForm, linesToArray, linesToObj, objToLines, type McpForm } from '@/components/extensions/mcpForm'
import { McpEmptyState, McpFormView } from '@/components/extensions/McpFormPanel'

const DISCOVERED_STATUS_LABELS: Record<string, string> = {
  connected: '已连接',
  online: '在线',
  ok: '正常',
  ready: '就绪',
  pending: '连接中',
  connecting: '连接中',
  error: '异常',
  failed: '失败',
  disconnected: '未连接',
}

function discoveredStatusLabel(status?: string): string {
  if (!status) return '-'
  return DISCOVERED_STATUS_LABELS[status] ?? status
}

/** MCP 服务器 CRUD（等价移植自内嵌的 McpView.vue 的列表 / 表单 / 启停 / 测试 / 删除）。 */
export function McpSection() {
  const [mode, setMode] = useState<'list' | 'add' | 'edit'>('list')
  const [servers, setServers] = useState<MCPServerConfig[]>([])
  const [serversLoading, setServersLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [discoveredServers, setDiscoveredServers] = useState<DiscoveredServer[]>([])

  const [form, setForm] = useState<McpForm>(emptyForm())
  const [editingId, setEditingId] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState('')
  const [saveMessageOk, setSaveMessageOk] = useState(false)
  const [availableTools, setAvailableTools] = useState<string[]>([])
  const [globalMessage, setGlobalMessage] = useState('')
  const [deletingId, setDeletingId] = useState('')
  const [loadingDetailId, setLoadingDetailId] = useState('')
  const [testingId, setTestingId] = useState<string | null>(null)
  const [testResultMap, setTestResultMap] = useState<Record<string, { success: boolean; error: string | null; toolCount?: number; serverName?: string; stderrTail?: string; hint?: string }>>({})
  const [toggling, setToggling] = useState<string[]>([])

  const loadServers = useCallback(async () => {
    setServersLoading(true)
    setLoadError('')
    try {
      const res = await api.listMcpServers()
      setServers((res.servers || []) as MCPServerConfig[])
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
    } finally {
      setServersLoading(false)
    }
  }, [])

  const loadDiscovered = useCallback(async () => {
    try {
      const data = await api.listMcpDiscovered()
      setDiscoveredServers(Array.isArray(data) ? data : [])
    } catch {
      setDiscoveredServers([])
    }
  }, [])

  useEffect(() => {
    void loadServers()
    void loadDiscovered()
  }, [loadServers, loadDiscovered])

  function showGlobal(msg: string) {
    setGlobalMessage(msg)
    window.setTimeout(() => setGlobalMessage((cur) => (cur === msg ? '' : cur)), 2500)
  }

  function startAdd() {
    setForm(emptyForm())
    setAvailableTools([])
    setSaveMessage('')
    setEditingId('')
    setMode('add')
  }

  function startAddWithExample() {
    setForm({
      ...emptyForm(),
      server_id: 'filesystem',
      transport: 'stdio',
      description: '让 AI 能够读取、写入和管理你电脑上的本地文件',
      command: 'npx',
      args: '-y\n@modelcontextprotocol/server-filesystem\n/path/to/allowed/dir',
    })
    setAvailableTools([])
    setSaveMessage('')
    setEditingId('')
    setMode('add')
  }

  function cancelForm() {
    setMode('list')
    setSaveMessage('')
    setForm(emptyForm())
    setEditingId('')
  }

  async function startEdit(server: MCPServerConfig) {
    setLoadingDetailId(server.server_id)
    setSaveMessage('')
    setAvailableTools([])
    try {
      const full = await api.getMcpServer(server.server_id)
      setForm({
        server_id: full.server_id,
        transport: full.transport,
        enabled: full.enabled,
        description: full.description || '',
        command: full.command || '',
        args: (full.args || []).join('\n'),
        env: objToLines(full.env),
        cwd: full.cwd || '',
        url: full.url || '',
        headers: objToLines(full.headers),
        timeout: full.timeout != null ? String(full.timeout) : '',
        tls_verify: full.tls_verify !== false,
        exposure: full.exposure ?? 'codemode',
        tool_exposure: full.tool_exposure ? JSON.stringify(full.tool_exposure, null, 2) : '',
        protocol: full.protocol ?? 'auto',
        allowed_tools: (full.allowed_tools || []).join('\n'),
        blocked_tools: (full.blocked_tools || []).join('\n'),
      })
      setEditingId(server.server_id)
      setMode('edit')
      try {
        const res = await api.listMcpServerTools(server.server_id)
        setAvailableTools(res.tools || [])
      } catch {
        setAvailableTools([])
      }
    } catch (e) {
      showGlobal('加载服务器详情失败: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setLoadingDetailId('')
    }
  }

  async function handleSave() {
    if (saving) return
    if (!form.server_id.trim()) {
      setSaveMessage('请填写服务器 ID')
      setSaveMessageOk(false)
      return
    }
    if (form.transport === 'stdio' && !form.command.trim()) {
      setSaveMessage('请填写命令')
      setSaveMessageOk(false)
      return
    }
    if (form.transport !== 'stdio' && !form.url.trim()) {
      setSaveMessage('请填写 URL')
      setSaveMessageOk(false)
      return
    }

    const body: MCPServerCreateBody = {
      server_id: form.server_id.trim(),
      transport: form.transport,
      enabled: form.enabled,
      description: form.description,
    }
    if (form.transport === 'stdio') {
      body.command = form.command
      const args = linesToArray(form.args)
      if (args.length) body.args = args
      const env = linesToObj(form.env)
      if (Object.keys(env).length) body.env = env
      if (form.cwd) body.cwd = form.cwd
    } else {
      body.url = form.url
      // pi 1.10 没有 per-server TLS 校验开关；不再提交 tls_verify，避免制造
      // “UI 上关了、实际仍在校验”的假开关。自签证书请走系统信任链。
      const headers = linesToObj(form.headers)
      if (Object.keys(headers).length) body.headers = headers
      if (form.timeout) body.timeout = Number(form.timeout)
    }
    const allowed = linesToArray(form.allowed_tools)
    if (allowed.length) body.allowed_tools = allowed
    const blocked = linesToArray(form.blocked_tools)
    if (blocked.length) body.blocked_tools = blocked
    body.exposure = form.exposure
    body.protocol = form.protocol
    if (form.tool_exposure.trim()) {
      try {
        const parsed = JSON.parse(form.tool_exposure) as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('必须是 JSON 对象')
        const allowed = new Set(['codemode', 'deferred', 'direct', 'hidden'])
        for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (!name.trim() || typeof value !== 'string' || !allowed.has(value)) {
            throw new Error(`工具 ${name || '(空)'} 的暴露策略必须是 codemode/deferred/direct/hidden`)
          }
        }
        body.tool_exposure = parsed as Record<string, 'codemode' | 'deferred' | 'direct' | 'hidden'>
      } catch (e) {
        setSaveMessage('单工具暴露覆盖格式错误：' + (e instanceof Error ? e.message : String(e)))
        setSaveMessageOk(false)
        return
      }
    }

    setSaving(true)
    setSaveMessage('')
    try {
      if (mode === 'add') {
        await api.createMcpServer(body)
        setSaveMessage('创建成功')
      } else {
        await api.updateMcpServer(editingId, body)
        setSaveMessage('保存成功')
      }
      setSaveMessageOk(true)
      api.reloadMcp().catch(() => {})
      setMode('list')
      setForm(emptyForm())
      setEditingId('')
      await loadServers()
    } catch (e) {
      setSaveMessage('失败: ' + (e instanceof Error ? e.message : String(e)))
      setSaveMessageOk(false)
    } finally {
      setSaving(false)
    }
  }

  async function toggleServer(serverId: string, enabled: boolean) {
    if (toggling.includes(serverId)) return
    setToggling((prev) => [...prev, serverId])
    try {
      await api.updateMcpServer(serverId, { enabled })
      api.reloadMcp().catch(() => {})
      setServers((prev) => prev.map((s) => (s.server_id === serverId ? { ...s, enabled } : s)))
      showGlobal(enabled ? `已启用 ${serverId}` : `已停用 ${serverId}`)
    } catch (e) {
      showGlobal('操作失败: ' + (e instanceof Error ? e.message : String(e)))
      await loadServers()
    } finally {
      setToggling((prev) => prev.filter((id) => id !== serverId))
    }
  }

  async function deleteServer(serverId: string) {
    if (deletingId) return
    if (!(await confirmAction({ message: `确定删除 MCP 服务器 "${serverId}" 吗？`, danger: true, confirmText: '删除' }))) return
    setDeletingId(serverId)
    try {
      const res = await api.deleteMcpServer(serverId)
      if (res?.servers) setServers(res.servers as MCPServerConfig[])
      else setServers((prev) => prev.filter((s) => s.server_id !== serverId))
      api.reloadMcp().catch(() => {})
      showGlobal(`已删除 ${serverId}`)
    } catch (e) {
      showGlobal('删除失败: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setDeletingId('')
    }
  }

  async function testServer(s: MCPServerConfig) {
    if (testingId) return
    setTestingId(s.server_id)
    setTestResultMap((prev) => ({ ...prev, [s.server_id]: { success: false, error: '测试中…' } }))
    try {
      const res = await api.testMcpConnection({ server_id: s.server_id })
      setTestResultMap((prev) => ({
        ...prev,
        [s.server_id]: {
          success: res.success,
          error: res.error ?? null,
          toolCount: res.tool_count,
          serverName: res.server_name,
          stderrTail: res.stderr_tail,
          hint: res.hint,
        },
      }))
    } catch (e) {
      setTestResultMap((prev) => ({ ...prev, [s.server_id]: { success: false, error: e instanceof Error ? e.message : String(e) } }))
    } finally {
      setTestingId(null)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-baseline justify-between gap-3 border-b border-[var(--nd-rule-strong)] pb-2">
        <div>
          <span className="nd-eyebrow">MCP</span>
          <h2 className="mt-0.5 font-heading text-title font-semibold tracking-[-0.01em] text-foreground">MCP 服务</h2>
        </div>
        {mode === 'list' ? (
          <Button variant="outline" size="sm" onClick={startAdd}>添加 MCP 服务器</Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={cancelForm}>← 返回列表</Button>
        )}
      </div>

      {globalMessage && (
        <div role="status" className="border-y border-[var(--nd-rule)] px-2 py-1.5 font-mono text-micro text-muted-foreground">{globalMessage}</div>
      )}

      {mode === 'list' ? (
        serversLoading ? (
          <div role="status" className="py-10 font-mono text-micro text-muted-foreground">加载中…</div>
        ) : loadError ? (
          <div role="alert" className="border-l-2 border-destructive py-2 pl-3 font-mono text-micro text-destructive">
            加载失败: {loadError}
            <div className="mt-2"><Button size="sm" onClick={() => void loadServers()}>重试</Button></div>
          </div>
        ) : (
          <>
            <McpMarket onInstalled={() => { void loadServers(); void loadDiscovered(); api.reloadMcp().catch(() => {}) }} />

            {servers.length === 0 ? (
              <McpEmptyState onAdd={startAdd} onExample={startAddWithExample} />
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] border-t border-l border-[var(--nd-rule)]">
                {servers.map((s) => (
                  <div key={s.server_id} className="flex flex-col gap-2 border-b border-r border-[var(--nd-rule)] p-3">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-ui font-medium text-foreground">{s.server_id}</span>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono text-micro text-muted-foreground">{s.transport === 'streamable_http' ? 'HTTP' : s.transport === 'stdio' ? 'stdio' : s.transport}{s.exposure ? ` · ${s.exposure}` : ''}</span>
                        <button
                          type="button"
                          title={s.enabled ? '已启用' : '已停用'}
                          aria-label={s.enabled ? `停用 ${s.server_id}` : `启用 ${s.server_id}`}
                          aria-pressed={s.enabled}
                          className={cn('size-4 rounded-sm border transition-colors duration-fast focus-visible:ring-2 focus-visible:ring-ring/55', s.enabled ? 'border-brand bg-brand' : 'border-[var(--nd-rule-strong)] bg-transparent')}
                          disabled={toggling.includes(s.server_id)}
                          onClick={() => void toggleServer(s.server_id, !s.enabled)}
                        />
                      </div>
                    </div>
                    {s.description && <div className="text-meta text-muted-foreground">{s.description}</div>}
                    <div className="font-mono text-micro text-muted-foreground">
                      {s.transport === 'stdio' ? (s.command || '-') : (s.url || '-')}
                    </div>
                    <div className="flex items-center gap-2 font-mono text-micro text-muted-foreground">
                      <span>{s.tool_count} 个工具</span>
                      {!s.enabled && <span>已停用</span>}
                    </div>
                    {testResultMap[s.server_id] && (
                      <div className={cn('font-mono text-micro', testResultMap[s.server_id].success ? 'text-link' : 'text-destructive')}>
                        <div>
                          {testResultMap[s.server_id].success
                            ? `✓ MCP 握手正常${typeof testResultMap[s.server_id].toolCount === 'number' ? ` · ${testResultMap[s.server_id].toolCount} 个工具` : ''}${testResultMap[s.server_id].serverName ? ` · ${testResultMap[s.server_id].serverName}` : ''}`
                            : `✗ ${testResultMap[s.server_id].error}`}
                        </div>
                        {!testResultMap[s.server_id].success && testResultMap[s.server_id].hint && (
                          <div className="mt-1 text-muted-foreground">{testResultMap[s.server_id].hint}</div>
                        )}
                        {!testResultMap[s.server_id].success && testResultMap[s.server_id].stderrTail && (
                          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all border-l-2 border-destructive/40 pl-2 text-micro text-muted-foreground">
                            {testResultMap[s.server_id].stderrTail}
                          </pre>
                        )}
                      </div>
                    )}
                    <div className="mt-1 flex gap-1">
                      <Button size="xs" variant="ghost" disabled={testingId !== null} onClick={() => void testServer(s)}>
                        {testingId === s.server_id ? '测试中…' : '测试连接'}
                      </Button>
                      <Button size="xs" variant="ghost" disabled={loadingDetailId === s.server_id} onClick={() => void startEdit(s)}>
                        {loadingDetailId === s.server_id ? '加载中…' : '编辑'}
                      </Button>
                      <Button size="xs" variant="ghost" className="text-destructive" disabled={deletingId === s.server_id} onClick={() => void deleteServer(s.server_id)}>
                        {deletingId === s.server_id ? '删除中…' : '删除'}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* OMP 自动发现 */}
            {discoveredServers.length > 0 && (
              <div className="border-y border-[var(--nd-rule)] py-3">
                <div className="mb-2 font-mono text-micro text-muted-foreground">OMP 自动发现</div>
                <div className="flex flex-col border-t border-[var(--nd-rule)]">
                  {discoveredServers.map((s) => (
                    <div key={s.id} className="border-b border-[var(--nd-rule)] py-2">
                      <div className="flex items-baseline gap-2">
                        <span className="text-ui font-medium text-foreground">{s.name}</span>
                        <span className={cn('font-mono text-micro', s.status === 'connected' || s.status === 'online' || s.status === 'ok' ? 'text-link' : 'text-destructive')}>{discoveredStatusLabel(s.status)}</span>
                        <span className="font-mono text-micro text-muted-foreground">自动</span>
                      </div>
                      {s.tools && s.tools.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5">
                          {s.tools.map((t) => <span key={t} className="font-mono text-micro text-muted-foreground">{t}</span>)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )
      ) : (
        <McpFormView
          form={form}
          setForm={setForm}
          editing={mode === 'edit'}
          availableTools={availableTools}
          saving={saving}
          saveMessage={saveMessage}
          saveMessageOk={saveMessageOk}
          onSave={() => void handleSave()}
          onCancel={cancelForm}
        />
      )}
    </div>
  )
}
