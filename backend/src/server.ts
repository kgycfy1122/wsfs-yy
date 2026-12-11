import app from './app.js'
import { config } from './config.js'
import { database } from './db.js'
import { redisClient } from './redis.js'
import { startTaobaoCache } from './taobao-cache.js'
import { startTaobaoDiagnoses } from './taobao-diagnosis-store.js'
import { startInventoryCache } from './inventory-cache.js'
import { configureDatabasePerformance } from './database-performance.js'
import { startTaobaoSourceEvents } from './taobao-source-events.js'
import { closeTaobaoDashboardEvents } from './routes/taobao.js'
import { startInventoryFetchSchedule } from './inventory-fetch.js'
import { recoverInterruptedUploadImports } from './upload-history.js'

async function start() {
  await redisClient.connect()
  await database.query('SELECT 1')
  await configureDatabasePerformance().catch((error: unknown) => console.error('Database performance settings:', error instanceof Error ? error.message : 'Unknown error'))
  await redisClient.ping()
  const recoveredUploads = await recoverInterruptedUploadImports()
  if (recoveredUploads) console.info(`Closed ${recoveredUploads} interrupted upload(s).`)
  const stopSourceEvents = await startTaobaoSourceEvents()
  const stopTaobaoCache = startTaobaoCache()
  // Resume durable historical jobs before processing later statistics dates.
  const stopTaobaoDiagnoses = config.taobaoDiagnosisEnabled ? startTaobaoDiagnoses() : async () => {}
  const stopInventoryCache = startInventoryCache()
  const stopInventoryFetchSchedule = startInventoryFetchSchedule()

  const server = app.listen(config.apiPort, config.apiHost, () => {
    console.log(`API listening at http://${config.apiHost}:${config.apiPort}`)
  })

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}; closing API server.`)
    closeTaobaoDashboardEvents()
    server.close(async (error) => {
      await stopSourceEvents()
      await stopTaobaoDiagnoses()
      await stopTaobaoCache()
      await stopInventoryCache()
      stopInventoryFetchSchedule()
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
