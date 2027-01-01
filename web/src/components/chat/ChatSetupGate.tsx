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
        <h3 className="text-base font-semibold">模型配置没读出来</h3>
        <p className="mt-2 text-sm text-muted-foreground">服务可能还在启动，等一会儿再试一下。</p>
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
        <h3 className="text-lg font-semibold">{noUsableModels ? '选好模型，就能开聊' : '先挑个模型吧'}</h3>
        <p className="mt-2 text-sm text-muted-foreground">
          {noUsableModels ? '已经有模型渠道了。去模型设置拉取模型，或填一个模型 ID。' : '想先聊两句，可以用内置免费模型。你也可以接上自己常用的云端服务或本地模型。'}
        </p>
        <div className="mt-6 flex gap-2">
          <Button nativeButton={false} render={<Link to="/providers" />}>前往模型设置</Button>
          <Button nativeButton={false} variant="ghost" render={<Link to="/help" />}>模型设置怎么用？</Button>
        </div>
      </div>
    </div>
  )
}
