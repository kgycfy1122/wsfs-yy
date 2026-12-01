import { createHash } from 'node:crypto'
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise'
import type { JushuitanApi, JushuitanRecord } from './jushuitan-client.js'
import { chinaDateTime, integerString, productColumns, productPatch, productQueryFields, shiftSourceDate,
  skuOf, sourceDate, stockColumns, stockPatch, type InventoryPatch } from './jushuitan-inventory-fields.js'

interface ProductCursor {
  phase: 'full' | 'windows' | 'idle'
  initialized: boolean
  page: number
  startedAt: string
  lastModified?: string
  from?: string
  to?: string
  end?: string
  watermark?: string
  needsAudit?: boolean
}
interface DailyState {
  status: 'idle' | 'running' | 'completed' | 'failed' | 'interrupted'
  nextRunAt: string
  day?: string
  attempts: number
  startedAt?: string
  completedAt?: string
  lastSuccessAt?: string
  error?: string
  counts?: SyncCounts
}
interface SyncCounts { productsRead: number; inventoryRead: number; inventoryApplied: number; unmatchedInventory: number }
interface StateRow extends RowDataPacket { sync_key: string; source_sku: string | null; payload: unknown }
interface SavedState { key: string; sku?: string; value: unknown }

function decoded<T>(value: unknown): T { return (typeof value === 'string' ? JSON.parse(value) : value) as T }
async function read<T>(connection: PoolConnection, key: string): Promise<T | undefined> {
  const [rows] = await connection.execute<StateRow[]>('SELECT payload FROM jushuitan_sync_state WHERE sync_key=?', [key])
  return rows[0] ? decoded<T>(rows[0].payload) : undefined
}
async function save(connection: PoolConnection, states: SavedState[]) {
  if (!states.length) return
  await connection.query('INSERT INTO jushuitan_sync_state (sync_key,source_sku,payload) VALUES ? ON DUPLICATE KEY UPDATE source_sku=VALUES(source_sku),payload=VALUES(payload)',
    [states.map(state => [state.key, state.sku ?? null, JSON.stringify(state.value)])])
}
async function atomic(connection: PoolConnection, write: () => Promise<void>) {
  await connection.beginTransaction()
  try { await write(); await connection.commit() } catch (error) { await connection.rollback(); throw error }
}
const itemKey = (kind: string, sku: string) => `${kind}:${createHash('sha256').update(sku).digest('hex')}`

async function writePatches(connection: PoolConnection, patches: InventoryPatch[], allowed: string[]) {
  const groups = new Map<string, { columns: string[]; rows: Array<Array<string | null>> }>()
  for (const patch of patches) {
    const columns = ['商品编码', ...allowed.filter(column => Object.hasOwn(patch, column))]
    if (columns.length === 1) continue
    const signature = columns.join('|')
    let group = groups.get(signature)
    if (!group) { group = { columns, rows: [] }; groups.set(signature, group) }
    group.rows.push(columns.map(column => patch[column]))
  }
  for (const { columns, rows } of groups.values()) {
    const quote = (column: string) => '`' + column + '`'
    await connection.query(`INSERT INTO \`商品库存表\` (${columns.map(quote).join(',')}) VALUES ? ON DUPLICATE KEY UPDATE ${columns.slice(1).map(column => `${quote(column)}=VALUES(${quote(column)})`).join(',')}`, [rows])
  }
}

async function applyProducts(connection: PoolConnection, records: JushuitanRecord[]) {
  if (!records.length) return
  const identities = records.map(row => ({ row, sku: skuOf(row), id: integerString(row.autoid, 'autoid', true), modified: sourceDate(row.modified) }))
  if (new Set(identities.map(item => item.id)).size !== identities.length || new Set(identities.map(item => item.sku)).size !== identities.length) {
    throw new Error('聚水潭同页商品身份重复，未提交本页')
  }
  const [previous] = await connection.query<StateRow[]>('SELECT sync_key,payload FROM jushuitan_sync_state WHERE sync_key IN (?)', [identities.map(item => 'product:' + item.id)])
  const known = new Map(previous.map(row => [row.sync_key, decoded<{ sku: string; modified: string }>(row.payload)]))
  const patches: InventoryPatch[] = [], states: SavedState[] = []
  for (const item of identities) {
    const old = known.get('product:' + item.id)
    if (old && old.modified > item.modified) continue
    if (old && old.sku !== item.sku) {
      const [collision] = await connection.query<RowDataPacket[]>('SELECT `商品编码` FROM `商品库存表` WHERE `商品编码`=?', [item.sku])
      if (collision.length) throw new Error('聚水潭商品编码变更与现有编码冲突，需要人工核对')
      await connection.execute('UPDATE `商品库存表` SET `商品编码`=? WHERE `商品编码`=?', [item.sku, old.sku])
    }
    patches.push(productPatch(item.row))
    states.push({ key: 'product:' + item.id, sku: item.sku, value: { sku: item.sku, modified: item.modified } })
  }
  await writePatches(connection, patches, productColumns)
  await save(connection, states)
}

async function applyInventory(connection: PoolConnection, records: JushuitanRecord[]) {
  if (!records.length) return 0
  const latest = new Map<string, JushuitanRecord>()
  for (const row of records) {
    const sku = skuOf(row), ts = BigInt(integerString(row.ts, 'ts', true)), old = latest.get(sku)
    if (!old || ts >= BigInt(integerString(old.ts, 'ts', true))) latest.set(sku, row)
  }
  records = [...latest.values()]
  const skus = records.map(skuOf)
  const [products] = await connection.query<StateRow[]>("SELECT source_sku FROM jushuitan_sync_state WHERE sync_key LIKE 'product:%' AND source_sku IN (?)", [skus])
  const known = new Set(products.map(row => row.source_sku))
  const [oldRows] = await connection.query<StateRow[]>('SELECT sync_key,payload FROM jushuitan_sync_state WHERE sync_key IN (?)', [skus.map(sku => itemKey('stock', sku))])
  const previous = new Map(oldRows.map(row => [row.sync_key, decoded<{ ts: string }>(row.payload)]))
  const patches: InventoryPatch[] = [], states: SavedState[] = [], resolved: string[] = []
  for (const row of records) {
    const sku = skuOf(row), ts = integerString(row.ts, 'ts', true), key = itemKey('stock', sku)
    const old = previous.get(key)
    if (old && BigInt(old.ts) > BigInt(ts)) continue
    if (!known.has(sku)) {
      states.push({ key: itemKey('pending', sku), sku, value: row })
      continue
    }
    patches.push(stockPatch(row))
    states.push({ key, sku, value: { ts } })
    resolved.push(itemKey('pending', sku))
  }
  await writePatches(connection, patches, stockColumns)
  await save(connection, states)
  if (resolved.length) await connection.query('DELETE FROM jushuitan_sync_state WHERE sync_key IN (?)', [resolved])
  return patches.length
}

export function nextInventoryRun(now: Date, time = '08:30') {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('JUSHUITAN_SYNC_TIME须为HH:mm')
  const day = chinaDateTime(now).slice(0, 10)
  let next = new Date(`${day}T${time}:00+08:00`)
  if (next.getTime() <= now.getTime()) next = new Date(next.getTime() + 86400_000)
  return next.toISOString()
}

export function createInventorySync(options: {
  pool: Pick<Pool, 'getConnection'>
  api: JushuitanApi
  lockName: string
  time?: string
  now?: () => Date
  sanitize?: (error: unknown) => string
  log?: (event: Record<string, unknown>) => void
  pageLimit?: number
}) {
  const now = options.now ?? (() => new Date())
  const pageLimit = options.pageLimit ?? 800
  const log = options.log ?? (() => {})
  const sanitize = options.sanitize ?? ((error: unknown) => error instanceof Error ? error.message : '同步失败')
  const lockName = 'jst-inventory:' + createHash('sha256').update(options.lockName).digest('hex').slice(0, 48)

  async function productSync(connection: PoolConnection, counts: SyncCounts, signal?: AbortSignal) {
    let cursor = await read<ProductCursor>(connection, 'products')
    const end = chinaDateTime(now())
    if (!cursor) cursor = { phase: 'full', initialized: false, page: 1, startedAt: end, needsAudit: true }
    if (cursor.phase === 'idle') cursor = { ...cursor, phase: 'windows', page: 1, from: shiftSourceDate(cursor.watermark!, -300), end,
      to: undefined }
    for (;;) {
      signal?.throwIfAborted()
      if (cursor.phase === 'idle') return
      if (cursor.phase === 'windows' && !cursor.to) {
        if (!cursor.from || !cursor.end || cursor.from > cursor.end) throw new Error('商品资料同步时间窗口无效')
        const span = cursor.initialized ? 3600 : 7 * 86400
        cursor.to = [shiftSourceDate(cursor.from, span), cursor.end].sort()[0]
      }
      const page = await options.api.query('/open/sku/query', { name: '%', page_index: cursor.page, page_size: 100,
        loadSkuBin: true, flds: productQueryFields,
        ...(cursor.phase === 'windows' ? { modified_begin: cursor.from, modified_end: cursor.to } : {}) }, signal)
      const rows = page.datas
      if (!Array.isArray(rows)) throw new Error('商品资料响应缺失')
      const hasNext = page.has_next === true || Number(page.data_count) > cursor.page * 100
      if (!rows.length && hasNext) throw new Error('商品资料返回空页但仍有后续数据，未推进进度')
      if (cursor.phase === 'windows' && Number(page.data_count) > (pageLimit - 1) * 100) {
        const seconds: number = (Date.parse(cursor.to!.replace(' ', 'T') + '+08:00') - Date.parse(cursor.from!.replace(' ', 'T') + '+08:00')) / 1000
        if (seconds <= 1) throw new Error('同一秒商品资料超出聚水潭分页上限，需要人工分段')
        cursor = { ...cursor, page: 1, to: shiftSourceDate(cursor.from!, Math.floor(seconds / 2)) }
        await save(connection, [{ key: 'products', value: cursor }])
        continue
      }
      const next: ProductCursor = { ...cursor, page: cursor.page + 1 }
      if (cursor.phase === 'full') {
        let last = cursor.lastModified
        for (const row of rows) {
          const modified = sourceDate(row.modified)
          if (last && modified < last) throw new Error('聚水潭全量商品排序改变，停止推进并保留断点')
          last = modified
        }
        next.lastModified = last
        if (hasNext && cursor.page >= pageLimit) {
          if (!last) throw new Error('无法确定全量分页接续时间')
          Object.assign(next, { phase: 'windows', from: last, to: undefined, end: chinaDateTime(now()), page: 1 })
        }
      }
      if (!hasNext) {
        if (cursor.phase === 'full' || cursor.to === cursor.end && !cursor.initialized) {
          // Re-read changes made during the non-atomic initial listing before accepting the baseline.
          Object.assign(next, { phase: 'windows', initialized: true, from: shiftSourceDate(cursor.startedAt, -300),
            to: undefined, end: chinaDateTime(now()), page: 1 })
        } else if (cursor.to === cursor.end) {
          Object.assign(next, { phase: 'idle', watermark: cursor.end, from: undefined, to: undefined, page: 1 })
        } else {
          Object.assign(next, { from: cursor.to, to: undefined, page: 1 })
        }
      }
      await atomic(connection, async () => {
        await applyProducts(connection, rows)
        await save(connection, [{ key: 'products', value: next }])
      })
      counts.productsRead += rows.length
      cursor = next
      if (counts.productsRead && counts.productsRead % 5000 < rows.length) log({ event: 'progress', stream: 'products', read: counts.productsRead })
      if (cursor.phase === 'idle') {
        const [totals] = await connection.query<RowDataPacket[]>("SELECT COUNT(*) AS records,COUNT(DISTINCT source_sku) AS skus FROM jushuitan_sync_state WHERE sync_key LIKE 'product:%'")
        if (Number(totals[0].records) !== Number(totals[0].skus)) throw new Error('聚水潭唯一ID与商品编码对应关系重复，需要人工核对')
        if (cursor.needsAudit) {
          const audit = await options.api.query('/open/sku/query', { name: '%', page_index: 1, page_size: 1, flds: 'sku_id,autoid,modified' }, signal)
          if (!Number.isSafeInteger(audit.data_count) || Number(totals[0].records) !== audit.data_count) {
            await save(connection, [{ key: 'products', value: { ...cursor, phase: 'windows', initialized: true, page: 1,
              from: shiftSourceDate(cursor.startedAt, -300), to: undefined, end: chinaDateTime(now()), needsAudit: true } }])
            throw new Error(`首次商品全量数量与聚水潭不一致（源${String(audit.data_count)}，本地${String(totals[0].records)}），保留数据与补读窗口，不标记同步成功`)
          }
          cursor.needsAudit = false
          await save(connection, [{ key: 'products', value: cursor }])
        }
      }
    }
  }

  async function pendingInventory(connection: PoolConnection, counts: SyncCounts, signal?: AbortSignal) {
    let after = 'pending:'
    for (;;) {
      signal?.throwIfAborted()
      const [rows] = await connection.query<StateRow[]>("SELECT sync_key,payload FROM jushuitan_sync_state WHERE sync_key LIKE 'pending:%' AND sync_key>? ORDER BY sync_key LIMIT 100", [after])
      if (!rows.length) return
      let applied = 0
      await atomic(connection, async () => { applied = await applyInventory(connection, rows.map(row => decoded<JushuitanRecord>(row.payload))) })
      counts.inventoryApplied += applied
      after = rows.at(-1)!.sync_key
    }
  }

  async function inventorySync(connection: PoolConnection, counts: SyncCounts, signal?: AbortSignal) {
    let cursor = (await read<{ ts: string }>(connection, 'inventory'))?.ts ?? '1'
    for (;;) {
      signal?.throwIfAborted()
      const page = await options.api.query('/open/inventory/query', { wms_co_id: 0, page_index: 1, page_size: 100, ts: cursor, has_lock_qty: true }, signal)
      const rows = page.inventorys
      if (!Array.isArray(rows)) throw new Error('库存响应缺失')
      if (!rows.length) return
      let next = BigInt(cursor)
      for (const row of rows) {
        const ts = BigInt(integerString(row.ts, 'ts', true))
        if (ts < BigInt(cursor)) throw new Error('库存游标倒退，未提交本页')
        if (ts > next) next = ts
      }
      if (next <= BigInt(cursor)) throw new Error('库存游标未推进，停止重复请求')
      let applied = 0
      await atomic(connection, async () => {
        applied = await applyInventory(connection, rows)
        await save(connection, [{ key: 'inventory', value: { ts: next.toString() } }])
      })
      counts.inventoryApplied += applied
      counts.inventoryRead += rows.length
      if (counts.inventoryRead && counts.inventoryRead % 5000 < rows.length) log({ event: 'progress', stream: 'inventory', read: counts.inventoryRead })
      cursor = next.toString()
    }
  }

  async function status() {
    const connection = await options.pool.getConnection()
    try {
      const [pending] = await connection.query<RowDataPacket[]>("SELECT COUNT(*) AS records FROM jushuitan_sync_state WHERE sync_key LIKE 'pending:%'")
      const [records] = await connection.query<RowDataPacket[]>('SELECT COUNT(*) AS records FROM `商品库存表`')
      return { timezone: 'Asia/Shanghai', time: options.time ?? '08:30', daily: await read<DailyState>(connection, 'daily') ?? null,
        products: await read<ProductCursor>(connection, 'products') ?? null, inventory: await read<{ ts: string }>(connection, 'inventory') ?? null,
        records: Number(records[0].records), unmatchedInventory: Number(pending[0].records) }
    } finally { connection.release() }
  }

  async function reconcileSkus(skus: string[], signal?: AbortSignal) {
    const requested = [...new Set(skus)]
    if (!requested.length || requested.length > 1000 || requested.some(sku => typeof sku !== 'string' || !sku.length || sku.length > 255 || sku.includes(','))) {
      throw new Error('补查商品编码无效；每次最多1000个，不支持包含逗号的编码')
    }
    const connection = await options.pool.getConnection()
    let locked = false, destroy = false
    const found = new Set<string>()
    try {
      const [locks] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?,0) AS acquired', [lockName])
      locked = Number(locks[0]?.acquired) === 1
      if (!locked) return { outcome: 'busy' as const, requested: requested.length, found: 0, missing: requested }
      for (let offset = 0; offset < requested.length; offset += 20) {
        const batch = requested.slice(offset, offset + 20)
        const page = await options.api.query('/open/sku/query', { sku_ids: batch.join(','), page_index: 1, page_size: 100,
          loadSkuBin: true, flds: productQueryFields }, signal)
        const rows = page.datas
        if (!Array.isArray(rows) || page.has_next || rows.some(row => !batch.includes(skuOf(row)))) throw new Error('商品精确补查响应异常，未提交本批')
        await atomic(connection, () => applyProducts(connection, rows))
        for (const row of rows) found.add(skuOf(row))
      }
      return { outcome: 'completed' as const, requested: requested.length, found: found.size, missing: requested.filter(sku => !found.has(sku)) }
    } finally {
      if (locked) {
        try { await connection.query('SELECT RELEASE_LOCK(?)', [lockName]) } catch { connection.destroy(); destroy = true }
      }
      if (!destroy) connection.release()
    }
  }

  async function run(force = false, signal?: AbortSignal) {
    const connection = await options.pool.getConnection()
    let locked = false, destroy = false
    try {
      const [locks] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?,0) AS acquired', [lockName])
      locked = Number(locks[0]?.acquired) === 1
      if (!locked) return { outcome: 'busy' as const }
      let daily = await read<DailyState>(connection, 'daily')
      if (!daily) {
        daily = { status: 'idle', nextRunAt: nextInventoryRun(now(), options.time), attempts: 0 }
        await save(connection, [{ key: 'daily', value: daily }])
      }
      if (!force && new Date(daily.nextRunAt).getTime() > now().getTime()) return { outcome: 'not_due' as const }
      const day = chinaDateTime(now()).slice(0, 10)
      daily = { ...daily, status: 'running', day, attempts: daily.day === day ? daily.attempts + 1 : 1, startedAt: now().toISOString(), error: undefined }
      await save(connection, [{ key: 'daily', value: daily }])
      const counts: SyncCounts = { productsRead: 0, inventoryRead: 0, inventoryApplied: 0, unmatchedInventory: 0 }
      log({ event: 'started', day, attempt: daily.attempts })
      try {
        await productSync(connection, counts, signal)
        await pendingInventory(connection, counts, signal)
        await inventorySync(connection, counts, signal)
        const [pending] = await connection.query<RowDataPacket[]>("SELECT COUNT(*) AS records FROM jushuitan_sync_state WHERE sync_key LIKE 'pending:%'")
        counts.unmatchedInventory = Number(pending[0].records)
        const completed = now()
        daily = { ...daily, status: 'completed', completedAt: completed.toISOString(), lastSuccessAt: completed.toISOString(),
          nextRunAt: nextInventoryRun(completed, options.time), counts }
        await save(connection, [{ key: 'daily', value: daily }])
        log({ event: 'completed', ...counts, nextRunAt: daily.nextRunAt })
        return { outcome: 'completed' as const, counts }
      } catch (error) {
        daily = { ...daily, status: signal?.aborted ? 'interrupted' : 'failed', error: sanitize(error), counts,
          nextRunAt: signal?.aborted ? now().toISOString() : daily.attempts < 3 ? new Date(now().getTime() + 15 * 60_000).toISOString() : nextInventoryRun(now(), options.time) }
        await save(connection, [{ key: 'daily', value: daily }])
        log({ event: daily.status, error: daily.error, nextRunAt: daily.nextRunAt })
        return { outcome: 'failed' as const, error: daily.error }
      }
    } finally {
      if (locked) {
        try { await connection.query('SELECT RELEASE_LOCK(?)', [lockName]) } catch { connection.destroy(); destroy = true }
      }
      if (!destroy) connection.release()
    }
  }
  return { run, status, reconcileSkus }
}
