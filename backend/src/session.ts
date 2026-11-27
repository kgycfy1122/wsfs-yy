import type { CookieOptions } from 'express'
import { config } from './config.js'

export const sessionCookieName = 'ops.sid'
export const sessionCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: config.nodeEnv === 'production',
  sameSite: 'lax',
  path: '/',
}
