/**
 * MCP 表单与引导卡片。
 *
 * 从 `views/ExtensionView.tsx` 搬出来：那个文件已经 1000 行以上，而这块（空态引导、
 * 新建/编辑表单、字段壳）与页面其余部分没有共享状态，搬走是纯搬家，不牵动逻辑。
 */

import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/common/EmptyState'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import type { MCPTransport } from '@/types'
import type { McpForm } from '@/components/extensions/mcpForm'

export function McpEmptyState({ onAdd, onExample }: { onAdd: () => void; onExample: () => void }) {
  return (
    <EmptyState
      title="开始使用 MCP 服务器"
      hint="MCP 是一种让 Maxma 与外部工具和服务安全连接的通用方式。通过添加 MCP 服务器，你的 AI 就能读取文件、查询信息、运行命令，能力大幅扩展。"
      variant="guided"
    >
      <div className="mt-4 grid w-full grid-cols-3 border-t border-[var(--nd-rule)] max-md:grid-cols-1">
        <GuideCard index="01" title="什么是 MCP？" text={'MCP 相当于 AI 与各种工具之间的"翻译官"。有了 MCP 服务器，Maxma 就能跟你的文件、数据库、网页等各种工具和服务"对话"，就像跟人交流一样自然。'} />
        <GuideCard index="02" title="常见用途" text="例如：读写和搜索本地文件、运行代码查看结果、获取网页内容、查询数据、管理代码版本、处理图片等。只要有命令行接口的工具或服务，都可以变成 MCP 服务器为 AI 所用。" />
        <GuideCard index="03" title="快速开始" text="1. 点击下方按钮添加服务器 2. 给服务器取个名字、选好连接方式 3. 填好必要信息，保存后即可启用" />
      </div>
      <div className="mt-4 flex gap-2">
        <Button onClick={onAdd}>添加 MCP 服务器</Button>
        <Button variant="ghost" onClick={onExample}>添加示例服务器</Button>
      </div>
    </EmptyState>
  )
}

function GuideCard({ index, title, text }: { index: string; title: string; text: string }) {
  return (
    <div className="border-r border-b border-[var(--nd-rule)] py-3 pr-4 text-left last:border-r-0">
      <span className="font-mono text-micro text-muted-foreground">{index}</span>
      <h4 className="mb-1 mt-0.5 text-ui font-medium text-foreground">{title}</h4>
      <p className="m-0 text-meta leading-relaxed text-muted-foreground">{text}</p>
    </div>
  )
}

export function McpFormView({
  form,
  setForm,
  editing,
  availableTools,
  saving,
  saveMessage,
  saveMessageOk,
  onSave,
  onCancel,
}: {
  form: McpForm
  setForm: (f: McpForm) => void
  editing: boolean
  availableTools: string[]
  saving: boolean
  saveMessage: string
  saveMessageOk: boolean
  onSave: () => void
  onCancel: () => void
}) {
  function patch(p: Partial<McpForm>) {
    setForm({ ...form, ...p })
  }
  const fieldClass = 'h-8 w-full border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 font-mono text-micro text-foreground outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-ring/35'
  return (
    <div className="flex flex-col gap-4 border-y border-[var(--nd-rule)] py-3">
      <div className="grid grid-cols-2 gap-4 max-md:grid-cols-1">
        <FormField label="服务器 ID" hint="唯一标识，创建后不可改">
          <Input aria-label="服务器 ID" value={form.server_id} disabled={editing} onChange={(e) => patch({ server_id: e.target.value })} />
        </FormField>
        <FormField label="连接方式">
          <select aria-label="连接方式" className={fieldClass} value={form.transport} onChange={(e) => patch({ transport: e.target.value as MCPTransport })}>
            <option value="stdio">stdio（本机启动程序）</option>
            <option value="streamable_http">Streamable HTTP（远程 HTTP）</option>
          </select>
        </FormField>
        <FormField label="描述">
          <Input aria-label="描述" value={form.description} onChange={(e) => patch({ description: e.target.value })} />
        </FormField>
        <FormField label="启用">
          <label className="flex h-9 items-center gap-2 text-ui text-foreground">
            <input type="checkbox" className="size-4" checked={form.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
            保存后启用
          </label>
        </FormField>

        <FormField label="工具暴露策略">
          <select aria-label="工具暴露策略" className={fieldClass} value={form.exposure} onChange={(e) => patch({ exposure: e.target.value as McpForm['exposure'] })}>
            <option value="codemode">codemode（默认：由脚本调用）</option>
            <option value="deferred">deferred（tool_search 按需加载）</option>
            <option value="direct">direct（直接声明给模型）</option>
            <option value="hidden">hidden（注册但不可达）</option>
          </select>
        </FormField>
        <FormField label="协议版本">
          <select aria-label="协议版本" className={fieldClass} value={form.protocol} onChange={(e) => patch({ protocol: e.target.value as McpForm['protocol'] })}>
            <option value="auto">auto（默认，先 initialize）</option>
            <option value="2026-07-28">2026-07-28（无状态修订版）</option>
          </select>
        </FormField>
        <FormField label="单工具暴露覆盖（JSON，可选）" hint='例如 {"read_file":"direct","write_*":"hidden"}；键为工具名，* 可作通配'>
          <textarea
            aria-label="单工具暴露覆盖（JSON）"
            className={cn(fieldClass, 'h-20 py-1.5')}
            value={form.tool_exposure}
            placeholder='{"read_file":"direct"}'
            onChange={(e) => patch({ tool_exposure: e.target.value })}
          />
        </FormField>

        {form.transport === 'stdio' ? (
          <>
            <FormField label="命令" hint="npx / python / node / docker 等（仅 stdio）">
              <Input aria-label="命令" value={form.command} onChange={(e) => patch({ command: e.target.value })} />
            </FormField>
            <FormField label="工作目录 cwd（可选）">
              <Input aria-label="工作目录 cwd" value={form.cwd} onChange={(e) => patch({ cwd: e.target.value })} />
            </FormField>
            <FormField label="参数（每行一个）">
              <textarea aria-label="参数（每行一个）" className={cn(fieldClass, 'h-20 py-1.5')} value={form.args} onChange={(e) => patch({ args: e.target.value })} />
            </FormField>
            <FormField label="环境变量（每行 KEY=VALUE）">
              <textarea aria-label="环境变量（每行 KEY=VALUE）" className={cn(fieldClass, 'h-20 py-1.5')} value={form.env} onChange={(e) => patch({ env: e.target.value })} />
            </FormField>
          </>
        ) : (
          <>
            <FormField label="URL">
              <Input aria-label="URL" value={form.url} onChange={(e) => patch({ url: e.target.value })} />
            </FormField>
            <FormField label="超时（毫秒，可选）">
              <Input aria-label="超时（毫秒）" type="number" value={form.timeout} onChange={(e) => patch({ timeout: e.target.value })} />
            </FormField>
            <FormField label="请求头（每行 KEY=VALUE）">
              <textarea aria-label="请求头（每行 KEY=VALUE）" className={cn(fieldClass, 'h-20 py-1.5')} value={form.headers} onChange={(e) => patch({ headers: e.target.value })} />
            </FormField>
            <FormField label="TLS 证书">
              <p className="text-caption leading-relaxed text-muted-foreground">
                pi 1.10 不支持按服务器关闭证书校验。自签证书请先加入系统信任链；填了也不会生效的开关已经移除。
              </p>
            </FormField>
          </>
        )}

        <FormField label="允许列表（每行一个，留空=全部开放）">
          <textarea aria-label="允许列表（每行一个）" className={cn(fieldClass, 'h-20 py-1.5')} value={form.allowed_tools} onChange={(e) => patch({ allowed_tools: e.target.value })} />
        </FormField>
        <FormField label="屏蔽列表（每行一个，优先级高于允许列表）">
          <textarea aria-label="屏蔽列表（每行一个）" className={cn(fieldClass, 'h-20 py-1.5')} value={form.blocked_tools} onChange={(e) => patch({ blocked_tools: e.target.value })} />
        </FormField>
      </div>

      {availableTools.length > 0 && (
        <div className="text-caption text-muted-foreground">
          该服务器已加载的工具：{availableTools.join('、')}
        </div>
      )}

      {saveMessage && (
        <div role="status" className={cn('text-ui', saveMessageOk ? 'text-link' : 'text-destructive')}>{saveMessage}</div>
      )}

      <div className="flex gap-2">
        <Button disabled={saving} onClick={onSave}>{saving ? '保存中…' : editing ? '保存配置' : '创建服务器'}</Button>
        <Button variant="outline" onClick={onCancel}>返回列表</Button>
      </div>
    </div>
  )
}

function FormField({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-ui font-medium text-foreground">{label}</label>
      {children}
      {hint && <span className="text-caption text-muted-foreground">{hint}</span>}
    </div>
  )
}
