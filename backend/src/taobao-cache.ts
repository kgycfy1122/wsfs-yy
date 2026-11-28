import { createHash, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { gzip, gunzip } from 'node:zlib'
import type { RowDataPacket } from 'mysql2/promise'
import { config } from './config.js'
import { database } from './db.js'
import { redisClient } from './redis.js'
import { buildTaobaoProducts, loadTaobaoRows } from './taobao-data.js'
import { onTaobaoSourceChanged } from './taobao-source-events.js'
import { createVersionedCache, type CacheEntry } from './versioned-cache.js'
import { attachDiagnosisResults } from './taobao-diagnosis-store.js'

const compress = promisify(gzip)
const decompress = promisify(gunzip)
const namespace = createHash('sha256').update(JSON.stringify([
  config.database.host, config.database.port, config.database.name,
])).digest('hex').slice(0, 24)
// Bump the schema suffix when the dashboard's data shape or formulas change.
const key = `operations:taobao:${namespace}:dashboard:v7`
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
  const connection = await database.getConnection()
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
    await connection.beginTransaction()
    const { asOf, rows, promotions } = await loadTaobaoRows(connection)
    const products = asOf ? buildTaobaoProducts(rows, promotions, asOf) : []
    await attachDiagnosisResults(connection, products)
    await connection.commit()
    return { products, totalCount: products.length, linkedCount: products.filter((p) => p.dataLinked).length,
      truncated: false, statisticsDate: asOf,
      refreshedAt: products.map((p) => p.refreshedAt).filter((v): v is string => Boolean(v)).sort().at(-1) ?? null }
  } catch (error) { await connection.rollback(); throw error } finally { connection.release() }
}

async function sourceVersion() {
  const [rows] = await database.query<RowDataPacket[]>(`SELECT
    (SELECT CAST(MAX(\`更新时间\`) AS CHAR) FROM \`运营主表\`) AS operations_version,
    (SELECT CAST(MAX(\`更新时间\`) AS CHAR) FROM \`商品主图表\`) AS images_version,
    (SELECT CAST(MAX(\`更新时间\`) AS CHAR) FROM \`推广表\`) AS promotion_version,
    (SELECT CAST(BIT_XOR(CRC32(CONCAT(\`商品ID\`, ':', COALESCE(\`合作等级\`, '')))) AS CHAR) FROM \`运营汇总表\`) AS cooperation_version,
    (SELECT CAST(BIT_XOR(CRC32(JSON_ARRAY(\`商品ID\`, \`人群计划\`, \`人群钱袋\`))) AS CHAR) FROM \`运营汇总表\`) AS crowd_plan_version,
    (SELECT CAST(MAX(\`诊断更新时间\`) AS CHAR) FROM \`运营汇总表\`) AS diagnosis_version,
    (SELECT CAST(BIT_XOR(CRC32(JSON_ARRAY(\`商品ID\`, \`人群入袋日期\`, \`关键词入袋日期\`,
      \`人群下次诊断日期\`, \`关键词下次诊断日期\`))) AS CHAR) FROM \`运营汇总表\`) AS diagnosis_result`)
  let revision = '0'
  if (redisClient.isReady) {
    try { revision = await redisClient.get(key + ':revision') ?? '0' } catch (error) { reportError(error) }
  }
  return JSON.stringify([rows[0], revision, fallbackRevision])
}

export const taobaoCache = createVersionedCache({
  version: sourceVersion,
  build: readDashboard,
  ...createRedisCacheStore<Awaited<ReturnType<typeof readDashboard>>>(redisClient, key),
  onError: reportError,
})

function invalidateSourceVersion() {
  // The local token also invalidates manual refresh and undo while Redis is unavailable.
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
  let worker: Promise<void> | undefined
  function warm() {
    dirty = true
    worker ??= Promise.resolve().then(async () => {
      while (dirty) {
        dirty = false
        await invalidations
        await taobaoCache.refresh().catch(reportError)
      }
    }).finally(() => { worker = undefined; if (dirty) warm() })
  }
  const stop = onTaobaoSourceChanged(() => {
    void invalidateSourceVersion()
    warm()
  })
  warm()
  return async () => {
    stop()
    await invalidations
    await worker
    await taobaoCache.idle()
  }
}
