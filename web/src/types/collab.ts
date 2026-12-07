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
}

/** 协作用户 */
export interface CollabUser {
  user_id: string
  username: string
  avatar?: string
  access_mode: 'read' | 'comment' | 'edit'
  joined_at: string
  cursor_position?: { line: number; column: number }
}
