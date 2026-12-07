import { createHash, randomUUID } from 'node:crypto'
import { config } from './config.js'
import { redisClient } from './redis.js'
import { readInventoryOverview } from './inventory-overview.js'
import type { InventoryBasis } from './inventory-replenishment.js'
import { createRedisCacheStore } from './taobao-cache.js'
import { onInventoryImported, onOperationsImported } from './taobao-source-events.js'
import { createVersionedCache } from './versioned-cache.js'
import { shouldDeferOperationsDiagnosis as shouldDeferForUploads } from './operations-import-workload.js'
import { startCacheRefreshSchedule } from './cache-refresh-schedule.js'

const namespace = createHash('sha256').update(JSON.stringify([config.database.host, config.database.port, config.database.name])).digest('hex').slice(0, 24)
const key = `operations:inventory:${namespace}:overview:v2`
let localRevision = ''
let redisRevision = '0'
let invalidations = Promise.resolve()
const reportError = (error: unknown) => console.error('Inventory overview cache:', error instanceof Error ? error.message : 'Unknown error')

async function sourceVersion() {
  await invalidations
  if (redisClient.isReady) {
    try { redisRevision = await redisClient.get(key + ':revision') ?? '0' } catch (error) { reportError(error) }
  }
  return `${redisRevision}:${localRevision}`
}

const cache = createVersionedCache({
  version: sourceVersion,
  build: () => readInventoryOverview(),
  ...createRedisCacheStore<Awaited<ReturnType<typeof readInventoryOverview>>>(redisClient, key),
  onError: reportError,
})

export async function readCachedInventoryOverview(basis: InventoryBasis, force = false) {
  const overview = await cache.refresh(force)
  return { ...overview, replenishmentBasis: basis,
    replenishment: { ...overview.replenishment, ...overview.replenishmentByBasis[basis] } }
}

export function startInventoryCache(refresh: () => Promise<unknown> = () => cache.refresh(true)) {
  let dirty = false, worker: Promise<void> | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined, stopped = false
  function retryAfterUploads() {
    retryTimer ??= setTimeout(() => { retryTimer = undefined; warm() }, 1000)
    retryTimer.unref()
  }
  function warm() {
    if (stopped) return
    dirty = true
    if (shouldDeferForUploads(true)) { retryAfterUploads(); return }
    worker ??= Promise.resolve().then(async () => {
      while (dirty && !stopped) {
        if (shouldDeferForUploads(true)) { retryAfterUploads(); return }
        await invalidations
        if (shouldDeferForUploads(true)) { retryAfterUploads(); return }
        dirty = false
        try { await refresh() }
        catch (error) { reportError(error); dirty = true; retryAfterUploads(); return }
      }
    }).finally(() => { worker = undefined; if (dirty && !stopped && !retryTimer) warm() })
  }
  function changed() {
    localRevision = randomUUID()
    invalidations = invalidations.then(async () => {
      if (redisClient.isReady) { await redisClient.incr(key + ':revision'); localRevision = '' }
    }).catch(reportError)
    warm()
  }
  const stops = [onInventoryImported(changed), onOperationsImported(changed)]
  const stopSchedule = startCacheRefreshSchedule(warm, config.cacheRefreshIntervalMinutes)
  warm()
  return async () => {
    stopped = true
    for (const stop of stops) stop()
    stopSchedule()
    clearTimeout(retryTimer)
    await invalidations
    await worker
    if (dirty && !shouldDeferForUploads()) await refresh().catch(reportError)
    await cache.idle()
  }
}
