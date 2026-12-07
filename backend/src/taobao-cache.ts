import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { promisify } from 'node:util'
import { gzip, gunzip } from 'node:zlib'
import type { RowDataPacket } from 'mysql2/promise'
import { config } from './config.js'
import { database } from './db.js'
import { redisClient } from './redis.js'
import { buildTaobaoProducts } from './taobao-data.js'
import { loadTaobaoGalleryRows } from './taobao-gallery-data.js'
import { onTaobaoSourceChanged } from './taobao-source-events.js'
import { createVersionedCache, type CacheEntry } from './versioned-cache.js'
import { attachDiagnosisResults } from './taobao-diagnosis-store.js'
import { readOperationsSettings } from './operations-rule-store.js'
import { shouldDeferOperationsDiagnosis as shouldDeferForUploads } from './operations-import-workload.js'
import { startCacheRefreshSchedule } from './cache-refresh-schedule.js'
import { isDiagnosisReplayPending } from './diagnosis-workload.js'

const compress = promisify(gzip)
const decompress = promisify(gunzip)
const namespace = createHash('sha256').update(JSON.stringify([
  config.database.host, config.database.port, config.database.name,
])).digest('hex').slice(0, 24)
// Bump the schema suffix when the dashboard's data shape or formulas change.
const key = `operations:taobao:${namespace}:dashboard:v14`
const publications = new EventEmitter()
publications.setMaxListeners(0)
let fallbackRevision = ''
let invalidations = Promise.resolve()

const reportError = (error: unknown) => {
  console.error('Taobao dashboard cache:', error instanceof Error ? error.message : 'Unknown error')
}

interface RedisStorage {
  isReady: boolean
  get: (key: string) => Promise<string | null>
  set: (key: string, value: string) => Promise<unknown>
}

export function createRedisCacheStore<T>(client: RedisStorage, storageKey: string) {
  return {
    async read(): Promise<CacheEntry<T> | null> {
      if (!client.isReady) return null
      const value = await client.get(storageKey)
      if (!value) return null
      const entry = JSON.parse((await decompress(Buffer.from(value, 'base64'))).toString('utf8')) as CacheEntry<T>
      if (typeof entry.version !== 'string' || !('data' in entry)) throw new Error('Invalid dashboard cache entry')
      return entry
    },
    async write(entry: CacheEntry<T>) {
      if (!client.isReady) return
      const value = (await compress(JSON.stringify(entry))).toString('base64')
      await client.set(storageKey, value)
    },
  }
}

async function readDashboard() {
  if (isDiagnosisReplayPending()) throw new Error('历史诊断正在按日期补算，完成后自动更新看板')
  const connection = await database.getConnection()
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
    await connection.beginTransaction()
    const { asOf, rows, promotions } = await loadTaobaoGalleryRows(connection)
    const operations = await readOperationsSettings(connection)
    const products = buildTaobaoProducts(rows, promotions, asOf, operations.rules)
    await attachDiagnosisResults(connection, products)
    await connection.commit()
    return { cacheRevision: randomUUID(), products, totalCount: products.length, linkedCount: products.filter((p) => p.dataLinked).length,
      truncated: false, statisticsDate: asOf,
      refreshedAt: products.map((p) => p.refreshedAt).filter((v): v is string => Boolean(v)).sort().at(-1) ?? null }
  } catch (error) { await connection.rollback(); throw error } finally { connection.release() }
}

async function sourceVersion() {
  const [rows] = await database.query<RowDataPacket[]>(`SELECT
    (SELECT CAST(JSON_ARRAY(COUNT(*), BIT_XOR(CRC32(JSON_ARRAY(\`商品ID\`, \`货号\`, \`上新日期\`, \`季节\`,
      \`图片\`, \`淘宝类目\`, \`SPU运营状态\`, \`一口价\`, \`设计师\`))), COALESCE(SUM(CRC32(JSON_ARRAY(\`商品ID\`, \`货号\`,
      \`上新日期\`, \`季节\`, \`图片\`, \`淘宝类目\`, \`SPU运营状态\`, \`一口价\`, \`设计师\`))), 0)) AS CHAR)
      FROM \`运营商品信息\`) AS product_info_version,
    (SELECT CAST(MAX(\`更新时间\`) AS CHAR) FROM \`参谋数据\`) AS operations_version,
    (SELECT CAST(MAX(\`更新时间\`) AS CHAR) FROM \`推广数据\`) AS promotion_version,
    (SELECT CAST(BIT_XOR(CRC32(CONCAT(\`商品ID\`, ':', COALESCE(\`合作等级\`, '')))) AS CHAR) FROM \`诊断数据\`) AS cooperation_version,
    (SELECT CAST(BIT_XOR(CRC32(JSON_ARRAY(\`商品ID\`, \`人群计划\`, \`人群钱袋\`))) AS CHAR) FROM \`诊断数据\`) AS crowd_plan_version,
    (SELECT CAST(MAX(\`诊断更新时间\`) AS CHAR) FROM \`诊断数据\`) AS diagnosis_version,
    (SELECT CAST(BIT_XOR(CRC32(JSON_ARRAY(\`商品ID\`, \`人群入袋日期\`, \`关键词入袋日期\`,
      \`人群下次诊断日期\`, \`关键词下次诊断日期\`))) AS CHAR) FROM \`诊断数据\`) AS diagnosis_result`)
  let revision = '0'
  if (redisClient.isReady) {
    try { revision = await redisClient.get(key + ':revision') ?? '0' } catch (error) { reportError(error) }
  }
  const operations = await readOperationsSettings()
  return JSON.stringify([rows[0], operations.version, revision, fallbackRevision])
}

export const taobaoCache = createVersionedCache({
  version: sourceVersion,
  build: readDashboard,
  ...createRedisCacheStore<Awaited<ReturnType<typeof readDashboard>>>(redisClient, key),
  onError: reportError,
  onPublished: data => { publications.emit('published', data.cacheRevision) },
})

export function onTaobaoDashboardPublished(listener: (revision: string) => void) {
  publications.on('published', listener)
  return () => { publications.off('published', listener) }
}

function invalidateSourceVersion() {
  // The local token also invalidates manual refresh while Redis is unavailable.
  fallbackRevision = randomUUID()
  invalidations = invalidations.then(async () => {
    if (redisClient.isReady) {
      await redisClient.incr(key + ':revision')
      fallbackRevision = ''
    }
  }).catch(reportError)
  return invalidations
}

export async function refreshTaobaoDashboard() {
  await invalidateSourceVersion()
  return taobaoCache.refresh(true)
}

export function startTaobaoCache() {
  let dirty = false
  let forceRefresh = false
  let worker: Promise<void> | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  function retryAfterUploads() {
    retryTimer ??= setTimeout(() => { retryTimer = undefined; warm() }, 1000)
    retryTimer.unref()
  }
  function warm() {
    if (stopped) return
    dirty = true
    if (shouldDeferForUploads(true) || isDiagnosisReplayPending()) { retryAfterUploads(); return }
    worker ??= Promise.resolve().then(async () => {
      while (dirty && !stopped) {
        if (shouldDeferForUploads(true) || isDiagnosisReplayPending()) { retryAfterUploads(); return }
        await invalidations
        if (shouldDeferForUploads(true) || isDiagnosisReplayPending()) { retryAfterUploads(); return }
        dirty = false
        const force = forceRefresh
        forceRefresh = false
        try { await taobaoCache.refresh(force) }
        catch (error) { reportError(error); dirty = true; forceRefresh ||= force; retryAfterUploads(); return }
      }
    }).finally(() => { worker = undefined; if (dirty && !stopped && !retryTimer) warm() })
  }
  const stop = onTaobaoSourceChanged(() => {
    void invalidateSourceVersion()
    warm()
  })
  const stopSchedule = startCacheRefreshSchedule(() => { forceRefresh = true; warm() }, config.cacheRefreshIntervalMinutes)
  warm()
  return async () => {
    stopped = true
    stop()
    stopSchedule()
    clearTimeout(retryTimer)
    await invalidations
    await worker
    // Persist the final generation on graceful shutdown once active uploads have finished.
    if (dirty && !shouldDeferForUploads() && !isDiagnosisReplayPending()) await taobaoCache.refresh(forceRefresh).catch(reportError)
    await taobaoCache.idle()
  }
}
