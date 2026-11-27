import type { RequestHandler } from 'express'
import type { RowDataPacket } from 'mysql2'
import { database } from '../db.js'

interface ActiveUserRow extends RowDataPacket {
  is_active: number
}

export const requireActiveUser: RequestHandler = async (request, response, next) => {
  const userId = request.session.userId
  if (!userId) {
    response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: '请先登录。' } })
    return
  }

  try {
    const [rows] = await database.execute<ActiveUserRow[]>(
      'SELECT is_active FROM users WHERE id = ? LIMIT 1',
      [userId],
    )
    if (!rows[0] || rows[0].is_active !== 1) {
      response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: '请先登录。' } })
      return
    }
    next()
  } catch (error) {
    next(error)
  }
}
