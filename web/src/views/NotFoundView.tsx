import { Link } from 'react-router-dom'
import { MessageCircle, CircleHelp, Palette, MapPin } from 'lucide-react'
import type { ReactNode } from 'react'

interface ActionLinkProps {
  to: string
  icon: ReactNode
  title: string
  desc: string
  primary?: boolean
}

function ActionLink({ to, icon, title, desc, primary }: ActionLinkProps) {
  return (
    <Link
      to={to}
      className={
        'flex items-center gap-3 border-b border-[var(--nd-rule)] py-2.5 no-underline transition-colors duration-fast ease-standard hover:border-brand ' +
        (primary ? 'border-brand' : '')
      }
    >
      <span className="shrink-0 text-muted-foreground">{icon}</span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-ui font-medium text-foreground">{title}</span>
        <span className="text-meta text-muted-foreground">{desc}</span>
      </span>
    </Link>
  )
}

export default function NotFoundView() {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-md border-y border-[var(--nd-rule-strong)] py-8">
        <MapPin className="size-5 text-muted-foreground" />
        <h1 className="mt-1 font-heading text-hero leading-none text-foreground">404</h1>
        <p className="mb-1 mt-2 text-ui font-medium text-foreground">这页没找着</p>
        <p className="mb-4 max-w-[52ch] text-meta leading-relaxed text-muted-foreground">
          地址可能换了。先回对话接着聊，或者从下面挑个地方去看看。
        </p>
        <div className="flex flex-col border-t border-[var(--nd-rule)] text-left">
          <ActionLink to="/" primary icon={<MessageCircle className="size-4" />} title="返回对话" desc="继续与 AI 聊天" />
          <ActionLink to="/help" icon={<CircleHelp className="size-4" />} title="帮助中心" desc="了解 Maxma 能力与常见问题" />
          <ActionLink to="/appearance" icon={<Palette className="size-4" />} title="外观设置" desc="切换主题、字体与纹理" />
        </div>
      </div>
    </div>
  )
}
