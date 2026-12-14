import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

/**
 * 全站 `cn()` 的 tailwind-merge 配置。
 *
 * 默认配置只认 Tailwind 自带字号（text-xs…9xl）。我们的六档是自定义 token
 * （text-micro/caption/meta/ui/body/subtitle/display），默认配置会把它们当成
 * **文字颜色**：`cn('text-caption text-muted-foreground')` 里前一个被后者覆盖，
 * 字号静默失效、退回浏览器默认 16px。实测一屏因此出现 8 档字号，会话标签标题
 * 明明写的是 12px、渲染出来却是 16px。这里把自定义字号登记进 font-size 分组。
 *
 * （`duration-fast/base/slow` 也想过登记进时长分组，但 tailwind-merge v3 的自定义
 * classGroups 只接受内置分组名；`duration-*` 归在 `transition-duration` 之外，
 * 强行塞会类型报错。这点不影响观感——它们不会被别的 duration 覆盖。）
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        'text-micro',
        'text-caption',
        'text-meta',
        'text-ui',
        'text-body',
        'text-subtitle',
        'text-display',
        'text-section',
        'text-title',
        'text-hero',
      ],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
