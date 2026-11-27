import { Router } from 'express'
import { config } from '../config.js'
import { database } from '../db.js'
import { requireAdmin } from '../middleware/admin.js'
import { requireAllowedOrigin } from '../middleware/origin.js'
import { createManagedUser, parseUserCreate, parseUserUpdate, publicUser, updateManagedUser, userColumns, UserManagementError, type UserRecord } from '../users.js'

const router = Router()
router.use(requireAdmin)
router.use((_request, response, next) => { response.setHeader('Cache-Control', 'no-store'); next() })

router.get('/', async (_request, response, next) => {
  try {
    const [rows] = await database.query<UserRecord[]>(`SELECT ${userColumns} FROM users ORDER BY created_at DESC, id DESC`)
    response.json({ users: rows.map(publicUser), passwordMinLength: config.passwordMinLength })
  } catch (error) { next(error) }
})

router.post('/', requireAllowedOrigin, async (request, response, next) => {
  try {
    const user = await createManagedUser(String(request.session.userId), request.session.userVersion ?? 0, parseUserCreate(request.body))
    response.status(201).json({ user })
  } catch (error) {
    if (error instanceof UserManagementError) {
      response.status(error.status).json({ error: { code: error.code, message: error.message } }); return
    }
    next(error)
  }
})

router.patch('/:id', requireAllowedOrigin, async (request, response, next) => {
  const id = String(request.params.id)
  if (!/^[1-9]\d{0,19}$/.test(id)) {
    response.status(400).json({ error: { code: 'INVALID_USER_ID', message: '用户ID无效。' } }); return
  }
  try {
    const result = await updateManagedUser(String(request.session.userId), request.session.userVersion ?? 0, id, parseUserUpdate(request.body))
    if (result.own && result.sessionVersion !== (request.session.userVersion ?? 0)) {
      request.session.userVersion = result.sessionVersion
      await new Promise<void>((resolve, reject) => request.session.save((error) => error ? reject(error) : resolve()))
    }
    response.json({ user: result.user })
  } catch (error) {
    if (error instanceof UserManagementError) {
      response.status(error.status).json({ error: { code: error.code, message: error.message } }); return
    }
    next(error)
  }
})

export default router
