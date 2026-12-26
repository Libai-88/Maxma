import { useAppInit } from '@/hooks/useAppInit'
import { QuickChatView } from '@/views/QuickChatView'

/** Quick Chat 独立入口：直接挂载所需组件，不从 router.tsx 连带拉入主壳层与路由图。 */
export function QuickChatApp() {
  useAppInit()
  return <QuickChatView />
}
