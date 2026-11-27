import type { RequestHandler } from 'express'
import type { RowDataPacket } from 'mysql2'
import { database } from '../db.js'

interface ActiveUserRow extends RowDataPacket {
  is_active: number
  session_version: number
}

export const requireActiveUser: RequestHandler = async (request, response, next) => {
  const userId = request.session.userId
  if (!userId) {
    response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: '请先登录。' } })
    return
  }

  try {
    const [rows] = await database.execute<ActiveUserRow[]>(
      'SELECT is_active, session_version FROM users WHERE id = ? LIMIT 1',
      [userId],
    )
    if (!rows[0] || rows[0].is_active !== 1 || Number(rows[0].session_version ?? 0) !== (request.session.userVersion ?? 0)) {
      response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: '请先登录。' } })
      return
    }
    next()
  } catch (error) {
    next(error)
  }
}
