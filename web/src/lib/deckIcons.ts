/**
 * 演示内置图标：从已安装的 lucide 图标库检索并渲染成 PNG 数据 URL。
 * 全离线可用；中文关键词用于让模型按语义找图标，英文名可直接命中 lucide。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  Activity, ArrowRight, ArrowUpRight, Award, Briefcase, Building2, Calendar, ChartColumn, ChartLine,
  ChartPie, CircleCheck, CircleDollarSign, CircleHelp, CircleX, ClipboardList, Clock, Cloud, Compass,
  Cpu, CreditCard, Database, Eye, Factory, FileText, Flag, Gauge, GitBranch, Globe, Goal, Handshake,
  Heart, Image as ImageIcon, Info, Key, Layers, LayoutGrid, Lightbulb, ListChecks, Lock, Mail, Map as MapIcon, MapPin,
  Megaphone, MessageCircle, Mic, Network, Package, Phone, Presentation, Puzzle, RefreshCw, Repeat,
  Rocket, Route, Scale, Search, Server, Settings, Shield, ShoppingCart, Sparkles, Star, Store, Target,
  ThumbsUp, TrendingDown, TrendingUp, TriangleAlert, Truck, User, UserPlus, Users, Video, Wallet,
  Wrench, Zap,
} from 'lucide-react'

export interface DeckIconEntry {
  /** lucide 的 kebab-case 名称。 */
  name: string
  zh: string[]
}

/** 常用商务演示图标（精选，控制检索噪声）。 */
export const DECK_ICONS: DeckIconEntry[] = [
  { name: 'trending-up', zh: ['增长', '上升', '趋势'] },
  { name: 'trending-down', zh: ['下降', '下滑'] },
  { name: 'chart-column', zh: ['柱状图', '数据', '统计'] },
  { name: 'chart-line', zh: ['折线图', '趋势'] },
  { name: 'chart-pie', zh: ['饼图', '占比', '份额'] },
  { name: 'target', zh: ['目标', '靶心', '达成'] },
  { name: 'goal', zh: ['目标', '球门'] },
  { name: 'flag', zh: ['里程碑', '旗帜', '目标'] },
  { name: 'rocket', zh: ['启动', '增长', '发射', '上线'] },
  { name: 'lightbulb', zh: ['想法', '洞察', '创意'] },
  { name: 'sparkles', zh: ['亮点', 'AI', '智能'] },
  { name: 'zap', zh: ['效率', '快速', '能量'] },
  { name: 'clock', zh: ['时间', '周期', '准时'] },
  { name: 'calendar', zh: ['日程', '计划', '日期'] },
  { name: 'users', zh: ['用户', '团队', '人群'] },
  { name: 'user', zh: ['用户', '个人'] },
  { name: 'user-plus', zh: ['新增用户', '招聘'] },
  { name: 'building-2', zh: ['公司', '企业', '组织'] },
  { name: 'briefcase', zh: ['业务', '工作', '商务'] },
  { name: 'handshake', zh: ['合作', '签约', '伙伴'] },
  { name: 'presentation', zh: ['演示', '汇报', 'PPT'] },
  { name: 'file-text', zh: ['文档', '报告', '方案'] },
  { name: 'clipboard-list', zh: ['清单', '任务', '核对'] },
  { name: 'circle-check', zh: ['完成', '通过', '正确'] },
  { name: 'triangle-alert', zh: ['风险', '警告', '问题'] },
  { name: 'circle-x', zh: ['失败', '未达', '错误'] },
  { name: 'info', zh: ['说明', '信息', '提示'] },
  { name: 'circle-help', zh: ['问题', '疑问', '求助'] },
  { name: 'search', zh: ['搜索', '调研', '寻找'] },
  { name: 'settings', zh: ['设置', '配置', '优化'] },
  { name: 'wrench', zh: ['工具', '优化', '实施'] },
  { name: 'shield', zh: ['安全', '保障', '风控'] },
  { name: 'lock', zh: ['安全', '加密', '权限'] },
  { name: 'key', zh: ['关键', '密钥', '核心'] },
  { name: 'globe', zh: ['全球', '市场', '国际'] },
  { name: 'map-pin', zh: ['地点', '区域', '门店'] },
  { name: 'map', zh: ['路线', '规划', '布局'] },
  { name: 'compass', zh: ['方向', '战略', '导航'] },
  { name: 'layers', zh: ['层级', '架构', '模块'] },
  { name: 'database', zh: ['数据', '存储', '数据库'] },
  { name: 'cloud', zh: ['云', '云端', '在线'] },
  { name: 'server', zh: ['服务', '后端', '系统'] },
  { name: 'cpu', zh: ['算力', '芯片', '技术'] },
  { name: 'git-branch', zh: ['分支', '版本', '路径'] },
  { name: 'route', zh: ['流程', '路径', '步骤'] },
  { name: 'list-checks', zh: ['清单', '检查', '任务'] },
  { name: 'repeat', zh: ['循环', '复购', '重复'] },
  { name: 'refresh-cw', zh: ['刷新', '迭代', '更新'] },
  { name: 'arrow-up-right', zh: ['上升', '增长', '提升'] },
  { name: 'arrow-right', zh: ['下一步', '推进', '箭头'] },
  { name: 'circle-dollar-sign', zh: ['收入', '资金', '成本'] },
  { name: 'wallet', zh: ['预算', '钱包', '支出'] },
  { name: 'credit-card', zh: ['支付', '交易', '消费'] },
  { name: 'shopping-cart', zh: ['销售', '订单', '电商'] },
  { name: 'package', zh: ['产品', '包裹', '交付'] },
  { name: 'truck', zh: ['物流', '配送', '供应链'] },
  { name: 'factory', zh: ['生产', '制造', '工厂'] },
  { name: 'store', zh: ['门店', '零售', '渠道'] },
  { name: 'megaphone', zh: ['营销', '宣传', '推广'] },
  { name: 'mail', zh: ['邮件', '联系', '通知'] },
  { name: 'phone', zh: ['电话', '联系', '客服'] },
  { name: 'message-circle', zh: ['沟通', '反馈', '对话'] },
  { name: 'star', zh: ['重点', '评分', '优秀'] },
  { name: 'award', zh: ['奖项', '荣誉', '认可'] },
  { name: 'thumbs-up', zh: ['认可', '好评', '满意'] },
  { name: 'heart', zh: ['喜爱', '健康', '关怀'] },
  { name: 'eye', zh: ['观察', '关注', '可见'] },
  { name: 'mic', zh: ['演讲', '发言', '音频'] },
  { name: 'video', zh: ['视频', '会议', '录制'] },
  { name: 'image', zh: ['图片', '视觉', '配图'] },
  { name: 'layout-grid', zh: ['矩阵', '结构', '布局'] },
  { name: 'network', zh: ['网络', '协同', '生态'] },
  { name: 'puzzle', zh: ['整合', '方案', '组件'] },
  { name: 'scale', zh: ['平衡', '权衡', '合规'] },
  { name: 'gauge', zh: ['效率', '指标', '仪表'] },
  { name: 'activity', zh: ['活跃', '动态', '监控'] },
]

const ICON_COMPONENTS: Record<string, unknown> = {
  'trending-up': TrendingUp,
  'trending-down': TrendingDown,
  'chart-column': ChartColumn,
  'chart-line': ChartLine,
  'chart-pie': ChartPie,
  target: Target,
  goal: Goal,
  flag: Flag,
  rocket: Rocket,
  lightbulb: Lightbulb,
  sparkles: Sparkles,
  zap: Zap,
  clock: Clock,
  calendar: Calendar,
  users: Users,
  user: User,
  'user-plus': UserPlus,
  'building-2': Building2,
  briefcase: Briefcase,
  handshake: Handshake,
  presentation: Presentation,
  'file-text': FileText,
  'clipboard-list': ClipboardList,
  'circle-check': CircleCheck,
  'triangle-alert': TriangleAlert,
  'circle-x': CircleX,
  info: Info,
  'circle-help': CircleHelp,
  search: Search,
  settings: Settings,
  wrench: Wrench,
  shield: Shield,
  lock: Lock,
  key: Key,
  globe: Globe,
  'map-pin': MapPin,
  map: MapIcon,
  compass: Compass,
  layers: Layers,
  database: Database,
  cloud: Cloud,
  server: Server,
  cpu: Cpu,
  'git-branch': GitBranch,
  route: Route,
  'list-checks': ListChecks,
  repeat: Repeat,
  'refresh-cw': RefreshCw,
  'arrow-up-right': ArrowUpRight,
  'arrow-right': ArrowRight,
  'circle-dollar-sign': CircleDollarSign,
  wallet: Wallet,
  'credit-card': CreditCard,
  'shopping-cart': ShoppingCart,
  package: Package,
  truck: Truck,
  factory: Factory,
  store: Store,
  megaphone: Megaphone,
  mail: Mail,
  phone: Phone,
  'message-circle': MessageCircle,
  star: Star,
  award: Award,
  'thumbs-up': ThumbsUp,
  heart: Heart,
  eye: Eye,
  mic: Mic,
  video: Video,
  image: ImageIcon,
  'layout-grid': LayoutGrid,
  network: Network,
  puzzle: Puzzle,
  scale: Scale,
  gauge: Gauge,
  activity: Activity,
}

function iconComponentOf(name: string): unknown {
  return ICON_COMPONENTS[name]
}

export function searchDeckIcons(query: string, limit = 12): Array<{ name: string; zh: string[] }> {
  const needle = String(query ?? '').trim().toLowerCase()
  if (!needle) return DECK_ICONS.slice(0, limit).map((entry) => ({ name: entry.name, zh: entry.zh }))
  const scored: Array<{ entry: DeckIconEntry; score: number }> = []
  for (const entry of DECK_ICONS) {
    let score = 0
    if (entry.name === needle) score = 100
    else if (entry.name.includes(needle) || needle.includes(entry.name)) score = Math.max(score, 60)
    for (const word of entry.zh) {
      if (word === needle) score = Math.max(score, 90)
      else if (word.includes(needle) || needle.includes(word)) score = Math.max(score, 50)
    }
    if (score > 0) scored.push({ entry, score })
  }
  if (scored.length === 0 && iconComponentOf(needle)) {
    return [{ name: needle, zh: [] }]
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ entry }) => ({ name: entry.name, zh: entry.zh }))
}

/** 生成 lucide 图标的独立 SVG（用于转 PNG 插入幻灯片）。 */
export function iconSvgMarkup(name: string, color: string, size = 256): string {
  const component = iconComponentOf(name)
  if (!component) return ''
  return renderToStaticMarkup(
    createElement(component as never, { size, color, strokeWidth: 2, absoluteStrokeWidth: false } as never),
  )
}

let cachedCanvas: HTMLCanvasElement | null = null

/** 把图标栅格化成 PNG data URL，避免 PPTX 导出对 SVG 支持不一致。 */
export async function iconPngDataUrl(name: string, color: string, size = 256): Promise<string> {
  const svg = iconSvgMarkup(name, color, size)
  if (!svg) throw new Error(`未知图标：${name}（先用 deck_assets kind=icon 搜索）`)
  if (!cachedCanvas) cachedCanvas = document.createElement('canvas')
  cachedCanvas.width = size
  cachedCanvas.height = size
  const ctx = cachedCanvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持 Canvas')
  ctx.clearRect(0, 0, size, size)
  const image = new Image()
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve()
    image.onerror = () => reject(new Error(`图标渲染失败：${name}`))
    image.src = dataUrl
  })
  ctx.drawImage(image, 0, 0, size, size)
  return cachedCanvas.toDataURL('image/png')
}
