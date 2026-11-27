import { createClient } from 'redis'
import { config } from './config.js'

export const redisClient = createClient({
  socket: {
    host: config.redis.host,
    port: config.redis.port,
  },
  ...(config.redis.password ? { password: config.redis.password } : {}),
})

redisClient.on('error', (error) => {
  console.error('Redis connection error:', error.message)
})
