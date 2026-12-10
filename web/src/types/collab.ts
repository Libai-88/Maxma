/**
 * 协作类型定义
 */

/** 会话分享链接 */
export interface SessionShare {
  share_id: string
  session_id: string
  created_by: string
  created_at: string
  expires_at?: string
  access_mode: 'read' | 'comment' | 'edit'
  password_protected: boolean
  access_count: number
  max_access?: number
  /** 可复制链接（`/share/<id>`），与前端路由一致。 */
  share_url?: string
  /** 已撤销的分享不会出现在列表里，但这个字段确实存在。 */
  revoked?: boolean
}

/** 创建分享请求 */
export interface CreateShareRequest {
  session_id: string
  access_mode: 'read' | 'comment' | 'edit'
  expires_in_hours?: number
  password?: string
  max_access?: number
}

/** 会话快照 */
export interface SessionSnapshot {
  snapshot_id: string
  session_id: string
  title: string
  created_at: string
  turn_count: number
  context_usage: {
    used: number
    capacity: number
  }
  /** 会话树上的叶子条目 id；恢复时挪回这里。 */
  leaf_id?: string | null
  /** 老快照（v14 之前）没有锚点，只能查看不能恢复。 */
  restorable?: boolean
}
