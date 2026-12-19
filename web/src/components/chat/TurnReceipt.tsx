import { ChevronDown } from 'lucide-react'

import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import { buildTurnReceipt } from '@/lib/turnReceipt'
import type { TurnUsage } from '@/types'

/**
 * 每轮回答的落款：先给一眼能读的模型、耗时与 token，再展开完整收据。
 * 常驻文字取代原先孤立的仪表盘图标，静止状态下也不会被误读成加载圈。
 */
export function TurnReceipt({ usage }: { usage: TurnUsage }) {
  const receipt = buildTurnReceipt(usage)

  return (
    <Popover>
      <PopoverTrigger
        type="button"
        className="turn-receipt-trigger"
        aria-label={receipt.ariaLabel}
      >
        <span className="turn-receipt-model">{receipt.model}</span>
        {receipt.headline.slice(1).map((part, index) => (
          <span key={`${part}-${index}`} className="turn-receipt-part">{part}</span>
        ))}
        <ChevronDown className="turn-receipt-chevron" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={8} className="turn-receipt-popover">
        <PopoverHeader className="turn-receipt-head">
          <span className="turn-receipt-eyebrow">本轮落款</span>
          <PopoverTitle className="turn-receipt-title">{receipt.model}</PopoverTitle>
          <PopoverDescription className="sr-only">{receipt.ariaLabel}</PopoverDescription>
        </PopoverHeader>
        <dl className="turn-receipt-rows">
          {receipt.rows.map((row) => (
            <div key={row.label} className="turn-receipt-row">
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
        {receipt.note && <p className="turn-receipt-note">{receipt.note}</p>}
      </PopoverContent>
    </Popover>
  )
}
