import { createHash } from 'node:crypto'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'
import { InventoryOrderEntryError } from './inventory-order-entries.js'
import { inventoryOrderDay, readInventoryOrderRevision } from './inventory-order-lifecycle.js'
import { allocateInventoryOrder } from './inventory-order-rules.js'
import { readInventorySpuSnapshot } from './inventory-spu-details.js'
import { readInventorySkuTaobaoNetSales } from './inventory-sales-trend.js'
import type { InventoryBasis } from './inventory-replenishment.js'

type Sku = { sku: string; color: string | null; size: string | null; theoreticalStock: number | null; gap: number | null; quantity: number | null; finalQuantity: number | null; ordered: boolean }
export type InventoryWorkflowStyle = { styleCode: string; name: string | null; orderQuantity: number; replenishmentUnits: number | null;
  fingerprint: string; status: string; skus: Sku[]; unallocated: number; difference: number }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const nullable = (value: unknown): number | null => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value)

export async function readInventoryWorkflow(connection: PoolConnection, basis: InventoryBasis, search = '', page = 1, selectedStyle?: string) {
  const revision = await readInventoryOrderRevision(connection), day = inventoryOrderDay(), batchKey = `${day}:${revision}:${basis}`
  const snapshot = await readInventorySpuSnapshot(connection, basis)
  const [reviews] = await connection.query<RowDataPacket[]>('SELECT style_code,status,fingerprint FROM `库存款式审核` WHERE batch_key=?', [batchKey])
  const reviewMap = new Map(reviews.map(row => [String(row.style_code), row]))
  const [finals] = await connection.query<RowDataPacket[]>('SELECT * FROM `库存SKU终审` WHERE batch_key=?', [batchKey])
  const query = search.trim().toLocaleLowerCase()
  const rows = snapshot.rows.filter(row => (selectedStyle ? row.styleCode === selectedStyle : Number(row.orderQuantity) > 0 || reviewMap.has(row.styleCode) || finals.some(item => item.style_code === row.styleCode))
    && (!query || [row.styleCode, row.name].some(value => String(value ?? '').toLocaleLowerCase().includes(query))))
  rows.sort((a, b) => a.styleCode < b.styleCode ? -1 : a.styleCode > b.styleCode ? 1 : 0)
  const total = rows.length, pages = Math.max(1, Math.ceil(total / 20)), currentPage = Math.min(page, pages)
  const selected = selectedStyle ? rows : rows.slice((currentPage - 1) * 20, currentPage * 20)
  const styles = selected.map(row => row.styleCode)
  const [stocks] = styles.length ? await connection.query<RowDataPacket[]>(`SELECT TRIM(\`款式编码\`) AS styleCode, TRIM(\`商品编码\`) AS sku,
    MIN(\`颜色\`) AS color, MIN(COALESCE(NULLIF(\`规格\`,''),\`颜色及规格\`)) AS size,
    SUM(CASE WHEN \`实际库存数\` IS NOT NULL OR \`采购在途数\` IS NOT NULL OR \`销退仓库存\` IS NOT NULL OR \`进货仓库存\` IS NOT NULL OR \`销退在途数\` IS NOT NULL OR \`订单占有数\` IS NOT NULL
    THEN COALESCE(\`实际库存数\`,0)+COALESCE(\`采购在途数\`,0)+COALESCE(\`销退仓库存\`,0)+COALESCE(\`进货仓库存\`,0)+COALESCE(\`销退在途数\`,0)-COALESCE(\`订单占有数\`,0) END) AS theoreticalStock
    FROM \`商品库存\` WHERE BINARY TRIM(\`款式编码\`) IN (?)
    GROUP BY BINARY TRIM(\`款式编码\`),TRIM(\`款式编码\`),BINARY TRIM(\`商品编码\`),TRIM(\`商品编码\`) ORDER BY BINARY sku`, [styles]) : [[]]
  const sales = stocks.length ? await readInventorySkuTaobaoNetSales(connection, { asOf: snapshot.trendAsOf, dates: snapshot.trendDates }, stocks.map(row => String(row.sku))) : new Map<string, string | null>()
  const result: InventoryWorkflowStyle[] = selected.map(row => {
    const orderQuantity = nullable(row.orderQuantity) ?? 0, demand = nullable(row.safetyDemand)
    const currentFinals = finals.filter(item => item.style_code === row.styleCode)
    const items: Sku[] = stocks.filter(stock => stock.styleCode === row.styleCode).map(stock => {
      const final = currentFinals.find(item => item.sku === stock.sku), theory = nullable(stock.theoreticalStock)
      const net = Math.max(0, nullable(sales.get(String(stock.sku))) ?? 0)
      const target = demand === null || row.safeDays === null ? null : Math.round(Number(row.safeDays) * net / 7)
      return { sku: String(stock.sku), color: stock.color, size: stock.size, theoreticalStock: theory,
        gap: theory === null || target === null ? null : Math.max(0, target - theory), quantity: null,
        finalQuantity: final ? Number(final.quantity) : null, ordered: Boolean(final?.ordered_at) }
    })
    for (const final of currentFinals) if (!items.some(item => item.sku === final.sku)) items.push({ sku: final.sku, color: final.color, size: final.size, theoreticalStock: null, gap: 0, quantity: null, finalQuantity: Number(final.quantity), ordered: Boolean(final.ordered_at) })
    const allocation = allocateInventoryOrder(orderQuantity, items)
    items.forEach((item, index) => { item.quantity = item.finalQuantity ?? (item.gap === null ? null : allocation.quantities[index] ?? null) })
    const fingerprint = digest([batchKey, row.styleCode, orderQuantity, items.map(item => [item.sku, item.gap, item.finalQuantity])])
    const review = reviewMap.get(row.styleCode)
    return { styleCode: row.styleCode, name: typeof row.name === 'string' ? row.name : null, orderQuantity,
      replenishmentUnits: nullable(row.replenishmentUnits), fingerprint, status: review?.fingerprint === fingerprint ? String(review.status) : 'pending',
      skus: items, unallocated: allocation.unallocated, difference: allocation.difference }
  })
  return { batchKey, basis, rows: result, total, page: currentPage, pages }
}

export async function getInventoryWorkflow(basis: InventoryBasis, search: string, page: number) {
  const connection = await database.getConnection()
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'); await connection.beginTransaction()
    const result = await readInventoryWorkflow(connection, basis, search, page)
    await connection.commit(); return result
  } catch (error) { await connection.rollback(); throw error } finally { connection.release() }
}

export function validateInventoryReview(value: unknown) {
  const body = value as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => !['styleCode', 'fingerprint', 'batchKey', 'action', 'sku'].includes(key))
    || typeof body.styleCode !== 'string' || !body.styleCode || body.styleCode.length > 255
    || typeof body.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(body.fingerprint)
    || typeof body.batchKey !== 'string' || !/^\d{4}-\d{2}-\d{2}:\d+:(daily|promotion)$/.test(body.batchKey)
    || !['approve-spu', 'reject-spu', 'approve-sku', 'order'].includes(String(body.action))
    || (body.sku !== undefined && (typeof body.sku !== 'string' || !body.sku || body.sku.length > 255))) throw new InventoryOrderEntryError(400, '审核参数无效')
  return body as { styleCode: string; fingerprint: string; batchKey: string; action: string; sku?: string }
}

export async function saveInventoryReview(body: ReturnType<typeof validateInventoryReview>, userId: string | undefined) {
  const connection = await database.getConnection()
  try {
    await connection.beginTransaction()
    await readInventoryOrderRevision(connection, true)
    if (body.action === 'order') {
      const [result] = await connection.query<import('mysql2/promise').ResultSetHeader>('UPDATE `库存SKU终审` SET ordered_at=COALESCE(ordered_at,CURRENT_TIMESTAMP(3)) WHERE batch_key=? AND style_code=?' + (body.sku ? ' AND sku=?' : ''), [body.batchKey, body.styleCode, ...(body.sku ? [body.sku] : [])])
      if (!result.affectedRows) throw new InventoryOrderEntryError(404, '没有可下单的终审明细')
    } else {
      const basis = body.batchKey.endsWith(':promotion') ? 'promotion' : 'daily'
      const current = await readInventoryWorkflow(connection, basis, '', 1, body.styleCode), row = current.rows[0]
      if (!row || current.batchKey !== body.batchKey || row.fingerprint !== body.fingerprint) throw new InventoryOrderEntryError(409, '下单数据已变化 请刷新后重新审核')
      if (body.action.endsWith('-spu')) {
        await connection.execute('INSERT INTO `库存款式审核` (batch_key,style_code,fingerprint,status,updated_by) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE fingerprint=VALUES(fingerprint),status=VALUES(status),updated_by=VALUES(updated_by)', [body.batchKey, body.styleCode, row.fingerprint, body.action === 'approve-spu' ? 'approved' : 'rejected', userId ?? null])
      } else {
        if (row.status !== 'approved') throw new InventoryOrderEntryError(409, '请先通过当前SPU审核')
        if (row.unallocated || row.difference) throw new InventoryOrderEntryError(409, '整款数量与SKU可分配数量不一致 请先核对库存缺口')
        const selected = row.skus.filter(item => (!body.sku || item.sku === body.sku) && item.finalQuantity === null)
        if (!selected.length) throw new InventoryOrderEntryError(409, '没有待审核的SKU')
        for (const item of selected) {
          if (item.quantity === null) throw new InventoryOrderEntryError(409, '该SKU暂无可用分配数量')
          await connection.execute('INSERT INTO `库存SKU终审` (batch_key,style_code,sku,color,size,quantity,approved_by) VALUES (?,?,?,?,?,?,?)', [body.batchKey, body.styleCode, item.sku, item.color, item.size, item.quantity, userId ?? null])
        }
        // Finalization itself must not invalidate the already-approved parent.
        const updated = (await readInventoryWorkflow(connection, basis, '', 1, body.styleCode)).rows[0]!
        await connection.execute('UPDATE `库存款式审核` SET fingerprint=? WHERE batch_key=? AND style_code=?', [updated.fingerprint, body.batchKey, body.styleCode])
      }
    }
    await connection.commit(); return { saved: true }
  } catch (error) { await connection.rollback(); throw error } finally { connection.release() }
}

export async function readInventoryPurchases(executor: Pick<PoolConnection, 'query'> = database) {
  const [rows] = await executor.query<RowDataPacket[]>('SELECT batch_key AS batchKey,style_code AS styleCode,sku,color,size,CAST(quantity AS CHAR) AS quantity,CAST(approved_at AS CHAR) AS approvedAt,CAST(ordered_at AS CHAR) AS orderedAt FROM `库存SKU终审` ORDER BY approved_at DESC,BINARY style_code,BINARY sku')
  return rows
}
