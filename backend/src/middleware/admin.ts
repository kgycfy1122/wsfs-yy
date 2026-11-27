import type { RequestHandler } from 'express'
import type { RowDataPacket } from 'mysql2'
import { database } from '../db.js'

interface UserRoleRow extends RowDataPacket {
  role: string
  is_active: number
  session_version: number
}

export const requireAdmin: RequestHandler = async (request, response, next) => {
  const userId = request.session.userId
  if (!userId) {
    response.status(401).json({
      error: { code: 'UNAUTHENTICATED', message: '请先登录。' },
    })
    return
  }

  try {
    const [rows] = await database.execute<UserRoleRow[]>(
      'SELECT role, is_active, session_version FROM users WHERE id = ? LIMIT 1',
      [userId],
    )
    const user = rows[0]

    if (!user || user.is_active !== 1 || Number(user.session_version ?? 0) !== (request.session.userVersion ?? 0)) {
      response.status(401).json({
        error: { code: 'UNAUTHENTICATED', message: '请先登录。' },
      })
      return
    }

    if (user.role !== 'admin' && user.role !== 'super_admin') {
      response.status(403).json({
        error: { code: 'ADMIN_REQUIRED', message: '仅管理员可以执行此操作。' },
      })
      return
    }

    next()
  } catch (error) {
    next(error)
  }
}
