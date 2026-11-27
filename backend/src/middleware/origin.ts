import type { RequestHandler } from 'express'
import { config } from '../config.js'

export const requireAllowedOrigin: RequestHandler = (request, response, next) => {
  const origin = request.get('origin')
  const fetchSite = request.get('sec-fetch-site')

  if (!origin || !config.allowedOrigins.includes(origin) || fetchSite === 'cross-site') {
    response.status(403).json({
      error: {
        code: 'ORIGIN_NOT_ALLOWED',
        message: '请求来源无效，请刷新页面后重试。',
      },
    })
    return
  }

  next()
}
