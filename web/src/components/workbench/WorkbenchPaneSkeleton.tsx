import { Skeleton } from '@/components/ui/skeleton'

/** 懒加载面板的结构占位：保持大致布局，避免从“正在加载”跳到真实内容时整块抖动。 */
export function WorkbenchPaneSkeleton() {
  return (
    <div
      className="flex h-full min-h-0 flex-col gap-3 p-4"
      aria-busy="true"
      aria-label="正在加载面板"
    >
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-4 w-28" />
        <div className="flex gap-1.5">
          <Skeleton className="size-7 rounded-md" />
          <Skeleton className="size-7 rounded-md" />
        </div>
      </div>
      <Skeleton className="h-8 w-full rounded-md" />
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        {[0, 1, 2, 3, 4].map((row) => (
          <Skeleton key={row} className={row === 0 ? 'h-10 w-full rounded-md' : 'h-8 w-full rounded-md'} />
        ))}
      </div>
    </div>
  )
}
