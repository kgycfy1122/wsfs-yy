import { RedisStore } from 'connect-redis'
import express from 'express'
import session from 'express-session'
import helmet from 'helmet'
import { config } from './config.js'
import { database } from './db.js'
import authRouter from './routes/auth.js'
import aiAgentsRouter from './routes/ai-agents.js'
import assistantRouter from './routes/assistant.js'
import taobaoRouter from './routes/taobao.js'
import taobaoRulesRouter from './routes/taobao-rules.js'
import uploadsRouter from './routes/uploads.js'
import usersRouter from './routes/users.js'
import userFilterTemplatesRouter from './routes/user-filter-templates.js'
import inventoryRouter from './routes/inventory.js'
import enterprisePlanningRouter from './routes/enterprise-planning.js'
import inventoryFetchRouter from './routes/inventory-fetch.js'
import { redisClient } from './redis.js'
import { sessionCookieName, sessionCookieOptions } from './session.js'

const app = express()

if (config.nodeEnv === 'production') app.set('trust proxy', 1)

app.disable('x-powered-by')
app.use(helmet())
app.use('/api/enterprise-planning/batch', express.json({ limit: '768kb' }))
app.use(express.json({ limit: '16kb' }))
app.use(
  session({
    name: sessionCookieName,
    secret: config.sessionSecret,
    store: new RedisStore({
      client: redisClient,
      prefix: 'operations:session:',
      ttl: config.sessionTtlSeconds,
    }),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      ...sessionCookieOptions,
      maxAge: config.sessionTtlSeconds * 1000,
    },
  }),
)

app.get('/api/health', async (_request, response, next) => {
  try {
    await database.query('SELECT 1')
    await redisClient.ping()
    response.json({ status: 'ok' })
  } catch (error) {
    next(error)
  }
})

app.use('/api/auth', authRouter)
app.use('/api/ai', aiAgentsRouter)
app.use('/api/assistant', assistantRouter)
app.use('/api/taobao/rules', taobaoRulesRouter)
app.use('/api/taobao', taobaoRouter)
app.use('/api/settings/uploads', uploadsRouter)
app.use('/api/settings/inventory-fetch', inventoryFetchRouter)
app.use('/api/users', usersRouter)
app.use('/api/me/taobao-filter-templates', userFilterTemplatesRouter)
app.use('/api/inventory', inventoryRouter)
app.use('/api/enterprise-planning', enterprisePlanningRouter)

app.use((_request, response) => {
  response.status(404).json({ error: { code: 'NOT_FOUND', message: '接口不存在。' } })
})

app.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => {
  if (response.headersSent) {
    next(error)
    return
  }
  console.error('API request failed:', error instanceof Error ? error.message : 'Unknown error')
  response.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试。' },
  })
})

export default app
