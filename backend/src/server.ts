import app from './app.js'
import { config } from './config.js'
import { database } from './db.js'
import { redisClient } from './redis.js'
import { startTaobaoCache } from './taobao-cache.js'
import { startTaobaoDiagnoses } from './taobao-diagnosis-store.js'
import { startJushuitanInventorySync } from './jushuitan-inventory-runtime.js'

async function start() {
  await redisClient.connect()
  await database.query('SELECT 1')
  await redisClient.ping()
  const stopTaobaoCache = startTaobaoCache()
  const stopTaobaoDiagnoses = startTaobaoDiagnoses()
  const stopInventorySync = startJushuitanInventorySync()

  const server = app.listen(config.apiPort, config.apiHost, () => {
    console.log(`API listening at http://${config.apiHost}:${config.apiPort}`)
  })

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}; closing API server.`)
    const inventoryStopped = stopInventorySync()
    server.close(async (error) => {
      await inventoryStopped
      await stopTaobaoDiagnoses()
      await stopTaobaoCache()
      await Promise.allSettled([database.end(), redisClient.quit()])
      process.exitCode = error ? 1 : 0
    })
  }

  process.once('SIGINT', () => shutdown('SIGINT'))
  process.once('SIGTERM', () => shutdown('SIGTERM'))
}

start().catch(async (error: unknown) => {
  console.error('API startup failed:', error instanceof Error ? error.message : 'Unknown error')
  await Promise.allSettled([
    database.end(),
    redisClient.isOpen ? redisClient.quit() : Promise.resolve(),
  ])
  process.exitCode = 1
})
