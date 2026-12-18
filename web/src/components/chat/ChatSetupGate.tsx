import { Link } from 'react-router-dom'
import { AlertTriangle, RotateCcw, Settings2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'

export function ProviderLoadFailure({
  retrying,
  onRetry,
}: {
  retrying: boolean
  onRetry: () => void
}) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-md rounded-xl bg-card p-6 text-center">
        <AlertTriangle className="mx-auto mb-3 size-6 text-muted-foreground" />
        <h3 className="text-base font-semibold">无法加载模型配置</h3>
        <p className="mt-2 text-sm text-muted-foreground">后端服务可能未就绪，请稍后重试。</p>
        <Button className="mt-4" disabled={retrying} onClick={onRetry}>
          {retrying ? <Spinner className="mr-2" /> : <RotateCcw className="mr-2" />} 重试
        </Button>
      </div>
    </div>
  )
}

export function NoProviderGuide({ noUsableModels }: { noUsableModels: boolean }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-lg rounded-xl bg-card p-7">
        <Settings2 className="mb-4 size-7 text-muted-foreground" />
        <h3 className="text-lg font-semibold">{noUsableModels ? '还差一步即可开始' : '开始使用 Maxma'}</h3>
        <p className="mt-2 text-sm text-muted-foreground">
          {noUsableModels ? '已找到模型提供商，但还没有可选择的模型。请在模型设置中拉取或填写模型 ID。' : 'Maxma 已内置免费模型通道，无需 API Key；也支持云端服务和本地模型。'}
        </p>
        <ol className="mt-5 flex flex-col gap-3">
          {[
            '点击下方按钮进入「模型 MODELS」设置页',
            '优先选择内置免费模型；也可以选择 DeepSeek、Qwen 或 OpenAI 等外部服务',
            '云端服务填入 API Key；Ollama 等本地服务无需 Key，保存后拉取模型',
          ].map((text, i) => (
            <li key={i} className="flex gap-3 text-sm">
              <span className="flex size-6 shrink-0 items-center justify-center border-l-2 border-brand pl-3 font-mono text-micro text-foreground tabular-nums">{i + 1}</span>
              <span className="text-muted-foreground">{text}</span>
            </li>
          ))}
        </ol>
        <div className="mt-6 flex gap-2">
          <Button nativeButton={false} render={<Link to="/providers" />}>前往模型设置</Button>
          <Button nativeButton={false} variant="outline" render={<Link to="/help" />}>了解更多</Button>
        </div>
        <p className="mt-4 text-xs text-muted-foreground">内置免费模型无需 API Key；Ollama 适合完全离线运行。</p>
      </div>
    </div>
  )
}
