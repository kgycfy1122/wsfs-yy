import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'
import { readSpuDetails } from './inventory-spu-details.js'
import { readInventoryCategories } from './inventory-categories.js'
import { netSalesAggregation, readInventoryNetSales } from './inventory-net-sales.js'
import { inventoryActualDays, inventoryDailySales, readInventorySalesWindow, readInventorySkuTaobaoSales, readInventorySkuTaobaoNetSales, taobaoNetSalesAggregation, taobaoSalesAggregation } from './inventory-sales-trend.js'
import { inventoryYesterday, otherSalesAggregation, readInventoryOtherSales } from './inventory-other-sales.js'
import { classifyInventorySales, inventorySalesLevelNote, inventorySafeDaysSql, type InventoryBasis } from './inventory-replenishment.js'

export const detailSortKeys = ['product', 'actualStock', 'orderLocked', 'purchaseTransit', 'lockedReturn', 'incomingStock',
  'returnTransit', 'theoreticalStock', 'taobaoSales', 'otherSales', 'safeDays', 'actualDays', 'totalSales', 'dailySales',
  'returnRate', 'promotionSpend', 'safetyDemand', 'replenishmentUnits'] as const
export class InventoryDetailsError extends Error {}
export interface InventoryDetailQuery {
  basis: InventoryBasis
  mode: 'spu' | 'sku'; search: string; category: string; sort: string; order: 'ascending' | 'descending'; page: number; pageSize: number
  level: string; stockStatus: string; season: string; arrivalFrom: string; arrivalTo: string
}
export function parseInventoryDetailQuery(query: Record<string, unknown>): InventoryDetailQuery {
  const { mode = 'spu', search = '', category = '', sort = 'product', order = 'ascending', page = '1', pageSize = '20' } = query
  const { level = '', stockStatus = '', season = '', arrivalFrom = '', arrivalTo = '' } = query
  const { basis = 'daily' } = query
  const validDate = (value: unknown) => typeof value === 'string' && (value === '' || /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value)
  if (typeof basis !== 'string' || !['daily', 'promotion'].includes(basis)
    || !['spu', 'sku'].includes(String(mode)) || typeof mode !== 'string' || typeof search !== 'string' || search.length > 200
    || typeof category !== 'string' || category.length > 1000 || typeof sort !== 'string' || !detailSortKeys.includes(sort as typeof detailSortKeys[number])
    || !['ascending', 'descending'].includes(String(order)) || typeof order !== 'string'
    || typeof page !== 'string' || !/^[1-9]\d{0,6}$/.test(page) || typeof pageSize !== 'string' || !['20', '50', '100'].includes(pageSize)
    || typeof level !== 'string' || !['', '零动销款', '滞销款', '平销款', '潜力款', '热卖款', '爆款'].includes(level)
    || typeof stockStatus !== 'string' || !['', 'shortage', 'available'].includes(stockStatus)
    || typeof season !== 'string' || season.length > 100 || !validDate(arrivalFrom) || !validDate(arrivalTo)
    || arrivalFrom && arrivalTo && String(arrivalFrom) > String(arrivalTo)
    || mode === 'sku' && (level || stockStatus || season || arrivalFrom || arrivalTo
      || !['product', ...Object.keys(numericFields), 'theoreticalStock', 'totalSales', 'taobaoSales', 'otherSales', 'dailySales', 'returnRate', 'safeDays', 'actualDays'].includes(sort))) {
    throw new InventoryDetailsError('库存明细筛选条件无效 请刷新后重试')
  }
  return { basis: basis as InventoryBasis, mode: mode as 'spu' | 'sku', search: search.trim(), category: category.trim(), sort,
    order: order as 'ascending' | 'descending', page: Number(page), pageSize: Number(pageSize),
    level: String(level), stockStatus: String(stockStatus), season: season.trim(), arrivalFrom: String(arrivalFrom), arrivalTo: String(arrivalTo) }
}
const numericFields: Record<string, string> = {
  actualStock: '实际库存数', orderLocked: '订单占有数', purchaseTransit: '采购在途数', lockedReturn: '销退仓库存',
  incomingStock: '进货仓库存', returnTransit: '销退在途数',
  replenishmentUnits: '建议采购数',
}
const theoreticalFields = ['实际库存数', '采购在途数', '销退仓库存', '进货仓库存', '销退在途数', '订单占有数']
const theoretical = `CASE WHEN ${theoreticalFields.map(field => `\`${field}\` IS NOT NULL`).join(' OR ')} THEN CAST(0 AS DECIMAL(40,4)) ${theoreticalFields.map(field => `${field === '订单占有数' ? '-' : '+'} COALESCE(\`${field}\`,0)`).join(' ')} END`
const quote = (key: string) => '`' + key + '`'

function sourceSql(mode: InventoryDetailQuery['mode'], pageOnly = false) {
  if (mode === 'sku') return `SELECT CONCAT('sku:',\`商品编码\`) AS id, NULLIF(TRIM(\`款式编码\`),'') AS styleCode,
    \`商品编码\` AS sku, \`商品名称\` AS name, \`图片\` AS image, NULL AS category,
    \`颜色\` AS color, COALESCE(NULLIF(\`规格\`,''),\`颜色及规格\`) AS size, 1 AS skuCount,
    ${Object.entries(numericFields).map(([key, field]) => `${quote(field)} AS ${quote(key)}`).join(',')}, ${theoretical} AS theoreticalStock
    FROM \`商品库存\`${pageOnly ? ' WHERE `商品编码` IN (?)' : ''}`
  const commonValue = (field: string) => `CASE WHEN COUNT(DISTINCT ${quote(field)})=1 THEN MIN(${quote(field)}) END`
  return `SELECT CONCAT('spu:',MIN(TRIM(\`款式编码\`))) AS id, TRIM(\`款式编码\`) AS styleCode, NULL AS sku,
    MIN(NULLIF(\`商品名称\`,'')) AS name, MIN(NULLIF(\`图片\`,'')) AS image, NULL AS category,
    NULL AS color, NULL AS size, COUNT(*) AS skuCount,
    ${Object.entries(numericFields).map(([key, field]) => `${['safeDays', 'actualDays'].includes(key) ? commonValue(field) : `SUM(${quote(field)})`} AS ${quote(key)}`).join(',')},
    SUM(${theoretical}) AS theoreticalStock FROM \`商品库存\`
    WHERE NULLIF(TRIM(\`款式编码\`),'') IS NOT NULL ${pageOnly ? 'AND TRIM(`款式编码`) IN (?)' : ''} GROUP BY TRIM(\`款式编码\`)`
}

export async function readInventoryDetails(query: InventoryDetailQuery, executor: Pick<PoolConnection, 'query'> = database) {
  if (query.mode === 'spu') return readSpuDetails(query, executor === database ? undefined : executor)
  return readStockDetails(query, executor)
}

async function readStockDetails(query: InventoryDetailQuery, executor: Pick<PoolConnection, 'query'>) {
  const otherSalesDate = inventoryYesterday()
  const [categoryInfo, salesWindow] = await Promise.all([readInventoryCategories(executor), readInventorySalesWindow(executor)])
  const direction = query.order === 'ascending' ? 'ASC' : 'DESC'
  const conditions: string[] = [], params: Array<string | string[]> = []
  const style = "NULLIF(TRIM(`款式编码`),'')"
  if (query.search) {
    const pattern = '%' + query.search.replace(/[!%_]/g, '!$&') + '%'
    if (query.mode === 'spu') {
      conditions.push("(code LIKE ? ESCAPE '!' OR MIN(NULLIF(`商品名称`,'')) LIKE ? ESCAPE '!')")
      params.push(pattern, pattern)
    } else {
      conditions.push("(" + style + " LIKE ? ESCAPE '!' OR `商品名称` LIKE ? ESCAPE '!' OR `商品编码` LIKE ? ESCAPE '!')")
      params.push(pattern, pattern, pattern)
    }
  }
  if (query.category) {
    const styles = [...categoryInfo.byStyle].filter(([, category]) => category === query.category).map(([style]) => style)
    conditions.push(styles.length ? 'BINARY TRIM(`款式编码`) IN (?)' : '0=1')
    if (styles.length) params.push(styles)
  }
  const filtered = conditions.length > 0
  const clause = filtered ? (query.mode === 'spu' ? ' HAVING ' : ' WHERE ') + conditions.join(' AND ') : ''
  const rawNumeric = query.sort === 'theoreticalStock' ? theoretical : numericFields[query.sort] ? quote(numericFields[query.sort]!) : ''
  const salesSort = ['totalSales', 'taobaoSales', 'otherSales', 'dailySales', 'returnRate'].includes(query.sort)
  // Dividing each net total by the same positive 7 preserves its numeric ordering.
  const salesSortField = query.sort === 'dailySales' ? 'netSalesLast7Days' : query.sort
  const grossQuantity = 'CAST(sales.taobaoSales AS DECIMAL(65,0))'
  const sort = query.sort === 'safeDays' ? inventorySafeDaysSql(grossQuantity, query.basis)
    : query.sort === 'actualDays' ? `CASE WHEN ${grossQuantity}>0 AND ${grossQuantity}<=${Number.MAX_SAFE_INTEGER}
      AND ABS(${theoretical})<=${Number.MAX_SAFE_INTEGER} THEN CAST((${theoretical}) AS DECIMAL(65,20)) * 7 / ${grossQuantity} END`
    : query.sort === 'returnRate' ? 'sales.returnRate' : salesSort ? 'CAST(sales.' + salesSortField + ' AS DECIMAL(65,0))'
    : query.sort === 'product' ? query.mode === 'spu' ? 'code' : 'COALESCE(' + style + ',`商品编码`)'
    : query.mode === 'sku' ? rawNumeric : ['actualDays', 'safeDays'].includes(query.sort)
      ? 'CASE WHEN COUNT(DISTINCT ' + rawNumeric + ')=1 THEN MIN(' + rawNumeric + ') END' : 'SUM(' + rawNumeric + ')'
  const keySql = query.mode === 'spu'
    ? 'SELECT TRIM(`款式编码`) AS code FROM `商品库存` WHERE ' + style + ' IS NOT NULL GROUP BY TRIM(`款式编码`)' + clause
      + ' ORDER BY ' + sort + ' ' + direction + ", CONCAT('spu:',MIN(TRIM(`款式编码`))) ASC"
    : 'SELECT `商品编码` AS code FROM `商品库存`'
      + (['totalSales', 'returnRate'].includes(query.sort) ? ' LEFT JOIN (' + netSalesAggregation('sku') + ') AS sales ON BINARY `商品库存`.`商品编码`=BINARY sales.salesCode' : '')
      + (['taobaoSales', 'safeDays', 'actualDays'].includes(query.sort) ? ' LEFT JOIN (' + taobaoSalesAggregation() + ') AS sales ON BINARY `商品库存`.`商品编码`=BINARY sales.salesCode' : '')
      + (query.sort === 'dailySales' ? ' LEFT JOIN (' + taobaoNetSalesAggregation() + ') AS sales ON BINARY `商品库存`.`商品编码`=BINARY sales.salesCode' : '')
      + (query.sort === 'otherSales' ? ' LEFT JOIN (' + otherSalesAggregation('sku') + ') AS sales ON BINARY `商品库存`.`商品编码`=BINARY sales.salesCode' : '')
      + clause + ' ORDER BY ' + (['safeDays', 'actualDays'].includes(query.sort) ? '(' + sort + ') IS NULL ASC, ' : salesSort ? 'sales.' + salesSortField + ' IS NULL ASC, ' : '') + sort + ' ' + direction + ", CONCAT('sku:',`商品编码`) ASC"
  // Only identifiers and the active sort/filter fields participate in the full-source pass.
  // Text, images and unrelated metrics are read for the selected page only.
  const [keyRows] = await executor.query<RowDataPacket[]>(keySql, ['taobaoSales', 'dailySales', 'safeDays', 'actualDays'].includes(query.sort)
    ? [salesWindow.dates[0] ?? null, salesWindow.asOf, ...params] : query.sort === 'otherSales' ? [otherSalesDate, ...params] : params)
  const total = keyRows.length, pages = Math.max(1, Math.ceil(total / query.pageSize)), page = Math.min(query.page, pages)
  const codes = keyRows.slice((page - 1) * query.pageSize, page * query.pageSize).map(row => row.code)
  const summaryWhere = query.mode === 'spu' ? ' WHERE ' + style + ' IS NOT NULL' + (filtered ? ' AND TRIM(`款式编码`) IN (?)' : '') : clause
  const summaryParams = query.mode === 'spu' ? filtered ? [keyRows.map(row => row.code)] : [] : params
  const summarySql = 'SELECT COUNT(DISTINCT ' + style + ') AS styleCount, CAST(SUM(' + theoretical + ') AS CHAR) AS theoreticalStock,'
    + ' NULL AS replenishmentUnits FROM `商品库存`' + summaryWhere
  const fields = [...Object.keys(numericFields), 'theoreticalStock']
  const projection = 'SELECT id, styleCode, sku, name, image, category, color, size, skuCount, '
    + fields.map(key => 'CAST(' + quote(key) + ' AS CHAR) AS ' + quote(key)).join(',')
  const [[summaryRows], [pageRows], netSales, taobaoSales, otherSales, weeklyNetSales] = codes.length ? await Promise.all([
    executor.query<RowDataPacket[]>(summarySql, summaryParams),
    executor.query<RowDataPacket[]>(projection + ' FROM (' + sourceSql(query.mode, true) + ') AS inventory', [codes]),
    readInventoryNetSales(executor, 'sku', codes.map(String)),
    readInventorySkuTaobaoSales(executor, salesWindow, codes.map(String)),
    readInventoryOtherSales(executor, 'sku', otherSalesDate, codes.map(String)),
    readInventorySkuTaobaoNetSales(executor, salesWindow, codes.map(String)),
  ]) : [[[{ styleCount: 0, theoreticalStock: null, replenishmentUnits: null }]], [[]], new Map<string, { totalSales: string | null; returnRate: number | null }>(), new Map<string, string | null>(), new Map<string, string | null>(), new Map<string, string | null>()]
  const summary = summaryRows[0]!
  const byCode = new Map(pageRows.map(row => [String(query.mode === 'spu' ? row.styleCode : row.sku), row]))
  const rows = codes.map(code => byCode.get(String(code))).filter((row): row is RowDataPacket => Boolean(row))
    .map(row => ({ ...row, category: categoryInfo.byStyle.get(String(row.styleCode ?? '').trim()) ?? null,
      totalSales: netSales.get(String(row.sku))?.totalSales ?? null, returnRate: netSales.get(String(row.sku))?.returnRate ?? null,
      taobaoSales: taobaoSales.get(String(row.sku)) ?? null,
      otherSales: otherSales.get(String(row.sku)) ?? null, dailySales: inventoryDailySales(weeklyNetSales.get(String(row.sku))),
      level: classifyInventorySales(taobaoSales.get(String(row.sku)), query.basis)?.level ?? null,
      safeDays: classifyInventorySales(taobaoSales.get(String(row.sku)), query.basis)?.safeDays ?? null,
      actualDays: inventoryActualDays(row.theoreticalStock, inventoryDailySales(taobaoSales.get(String(row.sku)))) }))
  return { mode: query.mode, basis: query.basis, rows, total, page, pageSize: query.pageSize, pages, categories: categoryInfo.categories,
    trendAsOf: salesWindow.asOf, trendDates: salesWindow.dates, otherSalesDate,
    summary: { styleCount: Number(summary.styleCount), theoreticalStock: summary.theoreticalStock as string | null,
      replenishmentUnits: summary.replenishmentUnits as string | null }, sortableKeys: detailSortKeys,
    notes: { totalSales: '聚水潭销售净销量合计 按商品编码汇总全部已导入日期和渠道',
      returnRate: '聚水潭销售退货数量合计 ÷ 销售数量合计 按商品编码汇总全部已导入日期和渠道 百分比保留两位小数',
      level: inventorySalesLevelNote,
      actualDays: '理论库存 ÷（淘宝近7天销售数量合计 ÷ 7）销售数量日均小于等于0时不计算',
      safeDays: `按销售层级匹配${query.basis === 'promotion' ? '大促' : '日常'}周转天数`,
      dailySales: `聚水潭销售淘宝渠道近7天净销量合计 ÷ 7 按商品编码汇总 ${salesWindow.dates.length ? salesWindow.dates[0] + '至' + salesWindow.asOf : '暂无可用淘宝日期'}`,
      otherSales: `聚水潭销售非淘宝渠道昨日销售数量合计 按商品编码汇总 ${otherSalesDate} 北京时间`,
      taobaoSales: `聚水潭销售淘宝渠道销售数量合计 按商品编码汇总 ${salesWindow.dates.length ? salesWindow.dates[0] + '至' + salesWindow.asOf : '暂无可用淘宝日期'}` } }
}
