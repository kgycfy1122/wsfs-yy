import argon2 from 'argon2'
import { Router, type Request, type RequestHandler } from 'express'
import { createHash, randomBytes } from 'node:crypto'
import type { ResultSetHeader } from 'mysql2'
import { config } from '../config.js'
import { database } from '../db.js'
import { redisClient } from '../redis.js'
import { sessionCookieName, sessionCookieOptions } from '../session.js'
import { requireAllowedOrigin } from '../middleware/origin.js'
import { hashOptions, validPasswordLength } from '../security/passwords.js'
import { normalizeUsername, publicUser, userColumns, type UserRecord } from '../users.js'

const router = Router()
router.use((_request, response, next) => { response.setHeader('Cache-Control', 'no-store'); next() })
const dummyPasswordHash = await argon2.hash(randomBytes(32).toString('hex'), hashOptions)
const incrementWindowScript = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
  return count
`

interface UserRow extends UserRecord {
  password_hash: string
}

function rateKey(scope: string, request: Request): string {
  const ipHash = createHash('sha256').update(request.ip || 'unknown').digest('hex')
  return `ops:auth:rate:${scope}:${ipHash}`
}

async function incrementRateKey(key: string, windowSeconds: number): Promise<number> {
  const value = await redisClient.eval(incrementWindowScript, {
    keys: [key],
    arguments: [String(windowSeconds)],
  })
  return Number(value)
}

function rateLimitedResponse(retryAfter: number) {
  return {
    error: {
      code: 'TOO_MANY_ATTEMPTS',
      message: '操作过于频繁，请稍后重试。',
    },
    retryAfter,
  }
}

const registrationRateLimit: RequestHandler = async (request, response, next) => {
  try {
    const key = rateKey('register', request)
    const count = await incrementRateKey(key, 3600)
    if (count > 10) {
      const ttl = Number(await redisClient.ttl(key))
      response.setHeader('Retry-After', String(Math.max(ttl, 1)))
      response.status(429).json(rateLimitedResponse(ttl))
      return
    }
    next()
  } catch (error) {
    next(error)
  }
}

const loginRateLimit: RequestHandler = async (request, response, next) => {
  try {
    const key = rateKey('login', request)
    const count = Number((await redisClient.get(key)) || 0)
    if (count >= 10) {
      const ttl = Number(await redisClient.ttl(key))
      response.setHeader('Retry-After', String(Math.max(ttl, 1)))
      response.status(429).json(rateLimitedResponse(ttl))
      return
    }
    response.locals.loginRateKey = key
    next()
  } catch (error) {
    next(error)
  }
}

async function establishSession(request: Request, userId: string, userVersion = 0): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    request.session.regenerate((error) => (error ? reject(error) : resolve()))
  })
  request.session.userId = userId
  request.session.userVersion = userVersion
  await new Promise<void>((resolve, reject) => {
    request.session.save((error) => (error ? reject(error) : resolve()))
  })
}

async function destroySession(request: Request): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    request.session.destroy((error) => (error ? reject(error) : resolve()))
  })
}

function requireAuthenticated(request: Request, response: Parameters<RequestHandler>[1], next: Parameters<RequestHandler>[2]) {
  if (!request.session.userId) {
    response.status(401).json({
      error: { code: 'UNAUTHENTICATED', message: '请先登录。' },
    })
    return
  }
  next()
}

router.post('/register', requireAllowedOrigin, registrationRateLimit, async (request, response, next) => {
  const body = request.body as { username?: unknown; password?: unknown }
  const username = normalizeUsername(body?.username)
  const password = typeof body?.password === 'string' ? body.password : ''

  if (!username) {
    response.status(400).json({
      error: {
        code: 'INVALID_USERNAME',
        message: '账号需为 3 至 32 位字母、数字、点、下划线或短横线。',
      },
    })
    return
  }

  if (!validPasswordLength(password)) {
    response.status(400).json({
      error: {
        code: 'INVALID_PASSWORD',
        message: `密码长度需为 ${config.passwordMinLength} 至 128 个字符。`,
      },
    })
    return
  }

  try {
    const passwordHash = await argon2.hash(password, hashOptions)
    const [result] = await database.execute<ResultSetHeader>(
      'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
      [username, passwordHash, 'operator'],
    )
    const [rows] = await database.execute<UserRecord[]>(`SELECT ${userColumns} FROM users WHERE id = ?`, [String(result.insertId)])
    const user = publicUser(rows[0]!)
    await establishSession(request, user.id)
    response.status(201).json({ user })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ER_DUP_ENTRY') {
      response.status(409).json({
        error: { code: 'USERNAME_TAKEN', message: '该账号已被注册。' },
      })
      return
    }
    next(error)
  }
})

router.post('/login', requireAllowedOrigin, loginRateLimit, async (request, response, next) => {
  const body = request.body as { username?: unknown; password?: unknown }
  const username = normalizeUsername(body?.username) || ''
  const password = typeof body?.password === 'string' ? body.password : ''

  try {
    if (Buffer.byteLength(password, 'utf8') > 1024) {
      await incrementRateKey(response.locals.loginRateKey, 900)
      response.status(401).json({
        error: { code: 'INVALID_CREDENTIALS', message: '账号或密码错误。' },
      })
      return
    }

    const [rows] = await database.execute<UserRow[]>(
      `SELECT ${userColumns}, password_hash
       FROM users WHERE username = ? LIMIT 1`,
      [username],
    )
    const user = rows[0]
    const passwordMatches = await argon2.verify(user?.password_hash || dummyPasswordHash, password)

    if (!user || user.is_active !== 1 || !passwordMatches) {
      await incrementRateKey(response.locals.loginRateKey, 900)
      response.status(401).json({
        error: { code: 'INVALID_CREDENTIALS', message: '账号或密码错误。' },
      })
      return
    }

    await redisClient.del(response.locals.loginRateKey)
    await establishSession(request, user.id, Number(user.session_version))
    response.json({ user: publicUser(user) })
  } catch (error) {
    next(error)
  }
})

router.get('/me', requireAuthenticated, async (request, response, next) => {
  try {
    const userId = request.session.userId
    if (!userId) {
      response.status(401).json({
        error: { code: 'UNAUTHENTICATED', message: '请先登录。' },
      })
      return
    }
    const [rows] = await database.execute<UserRow[]>(
      `SELECT ${userColumns}
       FROM users WHERE id = ? LIMIT 1`,
      [userId],
    )
    const user = rows[0]
    if (!user || user.is_active !== 1 || Number(user.session_version) !== (request.session.userVersion ?? 0)) {
      await destroySession(request)
      response.clearCookie(sessionCookieName, sessionCookieOptions)
      response.status(401).json({
        error: { code: 'UNAUTHENTICATED', message: '请先登录。' },
      })
      return
    }
    response.json({ user: publicUser(user) })
  } catch (error) {
    next(error)
  }
})

router.post('/logout', requireAllowedOrigin, async (request, response, next) => {
  try {
    await destroySession(request)
    response.clearCookie(sessionCookieName, sessionCookieOptions)
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

export default router
