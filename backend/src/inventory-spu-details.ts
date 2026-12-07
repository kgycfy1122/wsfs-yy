import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'
import type { InventoryDetailQuery } from './inventory-details.js'
import { calculateInventoryNeed, classifyInventorySales, inventorySalesLevelNote, type InventoryBasis } from './inventory-replenishment.js'
import { onInventoryImported, onOperationsImported, onTaobaoSourceChanged, onJushuitanSalesImported } from './taobao-source-events.js'
import { createVersionedCache } from './versioned-cache.js'
import { inventoryCategories } from './inventory-categories.js'
import { readInventoryNetSales } from './inventory-net-sales.js'
import { inventoryActualDays, inventoryDailySales, readInventorySalesTrend } from './inventory-sales-trend.js'
import { inventoryYesterday, readInventoryOtherSales } from './inventory-other-sales.js'
import { readInventoryOrderEntries } from './inventory-order-entries.js'
import { calculateInventoryOrder } from './inventory-order-rules.js'
import { inventoryOrderDay, readInventoryOrderRevision } from './inventory-order-lifecycle.js'

type Executor = Pick<PoolConnection, 'query'>
type DetailRow = Record<string, string | number | null | Array<number | null>> & { id: string; styleCode: string }
const fields = {
  actualStock: '实际库存数', orderLocked: '订单占有数', purchaseTransit: '采购在途数',
  lockedReturn: '销退仓库存', incomingStock: '进货仓库存', returnTransit: '销退在途数',
} as const
const stockFormula = Object.entries(fields).map(([key, field]) => `${key === 'orderLocked' ? '-' : '+'} COALESCE(\`${field}\`,0)`).join(' ')
const stockPresent = Object.values(fields).map(field => `\`${field}\` IS NOT NULL`).join(' OR ')
const numericSorts = new Set([...Object.keys(fields), 'theoreticalStock', 'taobaoSales', 'otherSales', 'totalSales', 'dailySales', 'returnRate',
  'safeDays', 'actualDays', 'promotionSpend', 'safetyDemand', 'replenishmentUnits'])

function scaled(value: string | number, scale = 4) {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value))
  if (!match || (match[3]?.length ?? 0) > scale) throw new Error('库存明细返回无效精度')
  return (match[1] ? -1n : 1n) * BigInt(match[2]! + (match[3] ?? '').padEnd(scale, '0'))
}
function decimal(value: bigint, scale = 4) {
  const sign = value < 0n ? '-' : '', digits = (value < 0n ? -value : value).toString().padStart(scale + 1, '0')
  return sign + digits.slice(0, -scale) + '.' + digits.slice(-scale)
}
function sum(rows: DetailRow[], key: string, scale = 4) {
  const values = rows.map(row => row[key]).filter((value): value is string | number => typeof value === 'number' || typeof value === 'string')
  return values.length ? decimal(values.reduce((total, value) => total + scaled(value, scale), 0n), scale) : null
}
const number = (value: unknown) => value === null || value === undefined || !Number.isFinite(Number(value))
  || Math.abs(Number(value)) > Number.MAX_SAFE_INTEGER ? null : Number(value)
function common(values: Set<string> | undefined) { return values?.size === 1 ? [...values][0]! : null }
function dateOffset(date: string, offset: number) {
  const result = new Date(date + 'T00:00:00Z'); result.setUTCDate(result.getUTCDate() + offset)
  return result.toISOString().slice(0, 10)
}

export async function readInventorySpuSnapshot(executor: Executor, basis: InventoryBasis = 'daily') {
  const orderRevision = await readInventoryOrderRevision(executor), orderDay = inventoryOrderDay()
  const otherSalesDate = inventoryYesterday()
  const [bounds] = await executor.query<RowDataPacket[]>('SELECT CAST(MAX(`统计日期`) AS CHAR) AS asOf FROM `参谋数据`')
  const asOf = bounds[0]?.asOf as string | null ?? null
  const dates = asOf ? Array.from({ length: 7 }, (_, i) => dateOffset(asOf, i - 6)) : []
  const stockRequest = executor.query<RowDataPacket[]>(`SELECT TRIM(\`款式编码\`) AS styleCode,
    MIN(NULLIF(\`商品名称\`,'')) AS name, MIN(NULLIF(\`图片\`,'')) AS image,
    COUNT(*) AS skuCount, MAX(CASE WHEN \`建议采购数\` IS NOT NULL THEN \`建议采购数\`>0 END) AS shortage,
    GROUP_CONCAT(DISTINCT \`虚拟分类\` SEPARATOR '|') AS orderSource,
    MAX(CASE WHEN ${stockPresent} THEN (0 ${stockFormula})<0 ELSE 0 END) AS negativeSku,
    ${Object.entries(fields).map(([key, field]) => `CAST(SUM(\`${field}\`) AS CHAR) AS \`${key}\``).join(',')},
    CAST(SUM(CASE WHEN ${stockPresent} THEN CAST(0 AS DECIMAL(40,4)) ${stockFormula} END) AS CHAR) AS theoreticalStock
    FROM \`商品库存\` WHERE NULLIF(TRIM(\`款式编码\`),'') IS NOT NULL
    GROUP BY BINARY TRIM(\`款式编码\`), TRIM(\`款式编码\`)`)
  const weeklyRequest = asOf ? executor.query<RowDataPacket[]>(`SELECT \`商品ID\` AS productId, TRIM(\`货号\`) AS styleCode,
    CAST(\`统计日期\` AS CHAR) AS date
    FROM \`参谋数据\` WHERE \`统计日期\` BETWEEN ? AND ? AND NULLIF(TRIM(\`货号\`),'') IS NOT NULL`, [dates[0], asOf]) : Promise.resolve([[]] as [RowDataPacket[]])
  const promotionRequest = asOf ? executor.query<RowDataPacket[]>(`SELECT \`商品ID\` AS productId, CAST(SUM(\`花费\`) AS CHAR) AS spend
    FROM \`推广数据\` WHERE \`日期\` BETWEEN ? AND ? GROUP BY \`商品ID\``, [dates[0], asOf]) : Promise.resolve([[]] as [RowDataPacket[]])
  const metadataRequest = executor.query<RowDataPacket[]>(`SELECT NULLIF(TRIM(\`款号\`),'') AS styleCode,
    NULLIF(TRIM(\`产品类目\`),'') AS category,
    NULLIF(TRIM(\`季节\`),'') AS season, CAST(\`上新日期\` AS CHAR) AS arrivalDate FROM \`SPU明细\``)
  const [[stocks], [weekly], [promotions], [metadata], netSales, salesTrend, otherSales, entries] = await Promise.all([stockRequest, weeklyRequest, promotionRequest, metadataRequest, readInventoryNetSales(executor, 'spu'), readInventorySalesTrend(executor), readInventoryOtherSales(executor, 'spu', otherSalesDate), readInventoryOrderEntries(executor)])
  const categories = inventoryCategories(metadata as Array<RowDataPacket & { styleCode: unknown; category: unknown }>)

  const productStyle = new Map<string, { style: string; date: string }>()
  for (const item of weekly) {
    const previous = productStyle.get(String(item.productId))
    if (!previous || String(item.date) > previous.date) productStyle.set(String(item.productId), { style: String(item.styleCode), date: String(item.date) })
  }
  const missingIds = [...new Set(promotions.map(item => String(item.productId)))].filter(id => !productStyle.has(id))
  if (asOf && missingIds.length) {
    // A promoted item may have no sales row this week. Resolve its last known exact style without duplicating historical rows.
    const [historical] = await executor.query<RowDataPacket[]>(`SELECT productId, styleCode FROM (
      SELECT \`商品ID\` AS productId, TRIM(\`货号\`) AS styleCode,
        ROW_NUMBER() OVER (PARTITION BY \`商品ID\` ORDER BY \`统计日期\` DESC) AS rowNumber
      FROM \`参谋数据\` WHERE \`商品ID\` IN (?) AND \`统计日期\`<=? AND NULLIF(TRIM(\`货号\`),'') IS NOT NULL
      ) latest WHERE rowNumber=1`, [missingIds, asOf])
    for (const item of historical) productStyle.set(String(item.productId), { style: String(item.styleCode), date: '' })
  }
  const spend = new Map<string, bigint>(), mappedStyles = new Set([...productStyle.values()].map(item => item.style))
  let hasPromotion = false
  for (const item of promotions) {
    if (item.spend === null) continue
    hasPromotion = true
    const style = productStyle.get(String(item.productId))?.style
    if (style) spend.set(style, (spend.get(style) ?? 0n) + scaled(String(item.spend), 2))
  }
  const seasons = new Map<string, Set<string>>(), arrivals = new Map<string, Set<string>>()
  for (const item of metadata) {
    const style = item.styleCode ? String(item.styleCode) : null
    if (!style) continue
    for (const [map, value] of [[seasons, item.season], [arrivals, item.arrivalDate]] as const) {
      if (value) { const values = map.get(style) ?? new Set<string>(); values.add(String(value)); map.set(style, values) }
    }
  }
  const rows: DetailRow[] = stocks.map(stock => {
    const style = String(stock.styleCode), trend = salesTrend.byStyle.get(style)
    const salesTotal = trend ? trend.reduce((total, value) => total + BigInt(value), 0n) : null
    const taobaoSales = salesTotal === null ? null : salesTotal <= BigInt(Number.MAX_SAFE_INTEGER)
      && salesTotal >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(salesTotal) : salesTotal.toString()
    const dailySales = inventoryDailySales(salesTrend.netByStyle.get(style))
    const netSalesLast7Days = number(salesTrend.netByStyle.get(style))
    const salesLast7Days = number(taobaoSales)
    const theory = number(stock.theoreticalStock)
    const tier = classifyInventorySales(taobaoSales, basis)
    const calculation = tier && salesLast7Days !== null && netSalesLast7Days !== null && netSalesLast7Days >= 0
      ? calculateInventoryNeed(salesLast7Days, theory ?? 0, basis, 0, netSalesLast7Days) : null
    const entry = entries.get(style)
    const automaticOrder = calculateInventoryOrder(calculation && theory !== null ? calculation.replenishmentUnits : null,
      entry?.minimumOrder, stock.orderSource, Boolean(Number(stock.negativeSku)))
    return { id: 'spu:' + style, styleCode: style, sku: null, name: stock.name, image: stock.image, category: categories.byStyle.get(style) ?? null,
      color: null, size: null, skuCount: Number(stock.skuCount), ...Object.fromEntries(Object.keys(fields).map(key => [key, stock[key] as string | null])),
      theoreticalStock: stock.theoreticalStock, shortage: stock.shortage === null ? null : Number(stock.shortage),
      trend: trend ?? (salesTrend.dates.length ? Array<number>(7).fill(0) : null), taobaoSales, dailySales, level: tier?.level ?? null,
      returnRate: netSales.get(style)?.returnRate ?? null, safeDays: tier?.safeDays ?? null,
      actualDays: inventoryActualDays(stock.theoreticalStock, inventoryDailySales(taobaoSales)),
      safetyDemand: calculation?.safetyDemand ?? null,
      replenishmentUnits: calculation && theory !== null ? calculation.replenishmentUnits : null,
      promotionSpend: spend.has(style) ? decimal(spend.get(style)!, 2) : hasPromotion && mappedStyles.has(style) ? '0.00' : null,
      season: common(seasons.get(style)), arrivalDate: common(arrivals.get(style)), status: null,
      totalSales: netSales.get(style)?.totalSales ?? null, otherSales: otherSales.get(style) ?? null,
      minimumOrder: entry?.minimumOrder ?? null, orderQuantity: entry?.orderQuantity ?? automaticOrder,
      automaticOrder, orderManualQuantity: entry?.orderQuantity ?? null, orderEntryToken: entry?.token ?? `${orderRevision}:${orderDay}:0`,
      orderSource: stock.orderSource ?? null, remark: entry?.remark ?? null }
  })
  return { rows, asOf, dates, trendAsOf: salesTrend.asOf, trendDates: salesTrend.dates, otherSalesDate, returnRateWindow: null,
    categories: [...new Set(rows.map(row => row.category).filter((value): value is string => typeof value === 'string'))].sort(),
    seasons: [...new Set(rows.map(row => row.season).filter((value): value is string => typeof value === 'string'))].sort() }
}

let revision = 0
export function invalidateInventoryOrderEntries() { revision++ }
let lease = 0, leaseExpires = 0
onInventoryImported(() => { revision++ })
onOperationsImported(() => { revision++ })
onTaobaoSourceChanged(() => { revision++ })
onJushuitanSalesImported(() => { revision++ })
// A short source lease also bounds staleness when another process imports data.
const createBasisCache = (basis: InventoryBasis) => createVersionedCache({
  version: async () => {
    if (Date.now() >= leaseExpires) { lease++; leaseExpires = Date.now() + 30000 }
    return `${revision}:${lease}:${inventoryYesterday()}`
  },
  build: async () => {
    const connection = await database.getConnection()
    try {
      await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
      await connection.beginTransaction()
      const result = await readInventorySpuSnapshot(connection, basis)
      await connection.commit()
      return result
    } catch (error) { await connection.rollback(); throw error } finally { connection.release() }
  },
  read: async () => null, write: async () => {},
  onError: (error: unknown) => console.error('Inventory SPU details:', error instanceof Error ? error.message : 'Unknown error'),
})
const caches = { daily: createBasisCache('daily'), promotion: createBasisCache('promotion') }

export async function readSpuDetails(query: InventoryDetailQuery, executor?: Executor) {
  const snapshot = executor ? await readInventorySpuSnapshot(executor, query.basis) : await caches[query.basis].refresh()
  const search = query.search.toLocaleLowerCase()
  const rows = snapshot.rows.filter(row => (!search || [row.styleCode, row.name].some(value => String(value ?? '').toLocaleLowerCase().includes(search)))
    && (!query.category || row.category === query.category) && (!query.level || row.level === query.level)
    && (!query.season || row.season === query.season)
    && (!query.stockStatus || (query.stockStatus === 'shortage' ? row.shortage === 1 : typeof row.actualStock === 'string' && scaled(row.actualStock) > 0n))
    && (!query.arrivalFrom || typeof row.arrivalDate === 'string' && row.arrivalDate >= query.arrivalFrom)
    && (!query.arrivalTo || typeof row.arrivalDate === 'string' && row.arrivalDate <= query.arrivalTo))
  const direction = query.order === 'ascending' ? 1 : -1
  rows.sort((a, b) => {
    const first = a[query.sort], second = b[query.sort]
    if (query.sort !== 'product') {
      if (first === null || second === null) { if (first !== second) return first === null ? 1 : -1 }
      else if (numericSorts.has(query.sort)) {
        if (query.sort === 'returnRate') {
          const difference = Number(first) - Number(second)
          return difference ? Math.sign(difference) * direction : a.styleCode < b.styleCode ? -1 : a.styleCode > b.styleCode ? 1 : 0
        }
        const sortable = (value: typeof first) => scaled(typeof value === 'string' ? value : Number(value).toFixed(4))
        const difference = sortable(first) - sortable(second)
        if (difference) return (difference > 0n ? 1 : -1) * direction
      }
    }
    const compare = a.styleCode < b.styleCode ? -1 : a.styleCode > b.styleCode ? 1 : 0
    return compare * (query.sort === 'product' ? direction : 1)
  })
  const total = rows.length, pages = Math.max(1, Math.ceil(total / query.pageSize)), page = Math.min(query.page, pages)
  const known = (key: string) => rows.some(row => row[key] !== null)
  return { mode: 'spu' as const, basis: query.basis, rows: rows.slice((page - 1) * query.pageSize, page * query.pageSize),
    total, page, pageSize: query.pageSize, pages, categories: snapshot.categories, seasons: snapshot.seasons,
    asOf: snapshot.asOf, dates: snapshot.dates, trendAsOf: snapshot.trendAsOf, trendDates: snapshot.trendDates, otherSalesDate: snapshot.otherSalesDate, returnRateWindow: snapshot.returnRateWindow,
    sortableKeys: ['product', ...numericSorts],
    notes: { trend: '聚水潭销售中淘宝渠道近7天的销售数量，按款式编码及日期汇总，缺失日期按0显示',
      taobaoSales: `聚水潭销售淘宝渠道销售数量合计 按款式编码汇总 ${snapshot.trendDates.length ? snapshot.trendDates[0] + '至' + snapshot.trendAsOf : '暂无可用淘宝日期'}`,
      totalSales: '聚水潭销售净销量合计 按款式编码汇总全部已导入日期和渠道',
      otherSales: `聚水潭销售非淘宝渠道昨日销售数量合计 按款式编码汇总 ${snapshot.otherSalesDate} 北京时间`,
      returnRate: '聚水潭销售退货数量合计 ÷ 销售数量合计 按款式编码汇总全部已导入日期和渠道 百分比保留两位小数',
      level: inventorySalesLevelNote,
      dailySales: `聚水潭销售淘宝渠道近7天净销量合计 ÷ 7 按款式编码汇总 ${snapshot.trendDates.length ? snapshot.trendDates[0] + '至' + snapshot.trendAsOf : '暂无可用淘宝日期'}`,
      actualDays: '理论库存 ÷（淘宝近7天销售数量合计 ÷ 7）销售数量日均小于等于0时不计算',
      safeDays: `按销售层级匹配${query.basis === 'promotion' ? '大促' : '日常'}周转天数`,
      safetyDemand: `${query.basis === 'promotion' ? '大促' : '日常'}安全周转天数 × 淘宝日均净销量 四舍五入取整 使用未取整日均 不重复扣退货率`,
      replenishmentUnits: '安全需求减理论库存，小于0按0，每款向上取整后汇总',
      minimumOrder: '从文字中识别唯一的正整数起订量 多个数量或范围不自动猜测', orderQuantity: '按需补件数和起订量自动计算 手工值仅当天有效 导入新数据后恢复自动', remark: '手动填写备注', status: '在SPU审核和SKU审核中处理',
      promotionSpend: '按参谋数据最新统计日期及此前6天汇总 商品ID精确关联到款号后合计',
      orderStyles: '计算需补件数大于0的不同款号数量', outOfStockStyles: '建议采购数大于0的不同款号数量' },
    summary: { styleCount: total,
      orderStyles: total === 0 ? 0 : known('replenishmentUnits') ? rows.filter(row => Number(row.replenishmentUnits) > 0).length : null,
      outOfStockStyles: total === 0 ? 0 : known('shortage') ? rows.filter(row => row.shortage === 1).length : null,
      theoreticalStock: sum(rows, 'theoreticalStock'), replenishmentUnits: sum(rows, 'replenishmentUnits'),
      promotionSpend: sum(rows, 'promotionSpend', 2) } }
}
