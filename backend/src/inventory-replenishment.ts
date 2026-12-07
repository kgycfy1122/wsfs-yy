import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { estimateInventoryReturnRate, inventoryReturnWindow } from './inventory-return-rate.js'

export type InventoryBasis = 'daily' | 'promotion'
export class InventoryBasisError extends Error {}
export function parseInventoryBasis(value: unknown): InventoryBasis {
  if (value === undefined || value === 'daily') return 'daily'
  if (value === 'promotion') return 'promotion'
  throw new InventoryBasisError('补货计算口径无效，请选择日常或大促。')
}

const tiers = [
  { minimum: 100, level: '爆款', daily: 30, promotion: 45 },
  { minimum: 50, level: '热卖款', daily: 20, promotion: 30 },
  { minimum: 15, level: '潜力款', daily: 15, promotion: 23 },
  { minimum: 5, level: '平销款', daily: 12, promotion: 18 },
  { minimum: 0, level: '滞销款', daily: 3, promotion: 5 },
] as const

export const inventorySalesLevelNote = '淘宝近7天销售数量合计 ÷ 7，按未取整销售数量日均匹配：0为零动销款，正数且小于5为滞销款，5至不足15为平销款，15至不足50为潜力款，50至不足100为热卖款，100及以上为爆款'

export function classifyInventorySales(salesLast7Days: string | number | null | undefined, basis: InventoryBasis = 'daily') {
  if (salesLast7Days === null || salesLast7Days === undefined || salesLast7Days === '') return null
  const sales = Number(salesLast7Days)
  if (!Number.isFinite(sales) || sales < 0 || sales > Number.MAX_SAFE_INTEGER) return null
  const grossDailySales = sales / 7
  const tier = tiers.find(item => grossDailySales >= item.minimum)!
  return { grossDailySales, level: sales === 0 ? '零动销款' : tier.level, safeDays: sales === 0 ? 0 : tier[basis] }
}

export function inventorySafeDaysSql(sales: string, basis: InventoryBasis) {
  return `CASE WHEN ${sales} IS NULL OR ${sales}<0 OR ${sales}>${Number.MAX_SAFE_INTEGER} THEN NULL
    WHEN ${sales}=0 THEN 0 ${tiers.map(tier => `WHEN ${sales}>=${tier.minimum * 7} THEN ${tier[basis]}`).join(' ')} END`
}

function finite(value: unknown): number {
  if (value === null || value === undefined || value === '') throw new Error('补货计算缺少数值')
  const number = Number(value)
  if (!Number.isFinite(number) || Math.abs(number) > Number.MAX_SAFE_INTEGER) throw new Error('补货计算数值超出安全范围')
  return number
}

export function calculateInventoryNeed(salesLast7Days: number, theoreticalStock: number, basis: InventoryBasis, returnRate = 0, netSalesLast7Days?: number) {
  const sales = finite(salesLast7Days), stock = finite(theoreticalStock)
  if (sales < 0) throw new Error('淘宝近7天销量不能为负数')
  if (!Number.isFinite(returnRate) || returnRate < 0 || returnRate > 1) throw new Error('用于补货计算的退货率必须在0至100%之间')
  const grossDailySales = sales / 7
  // Detail pages use imported net units directly; the standalone overview retains its existing estimate.
  const dailySales = netSalesLast7Days === undefined ? sales * (1 - returnRate) / 7 : finite(netSalesLast7Days) / 7
  if (dailySales < 0) throw new Error('用于补货计算的净销量不能为负数')
  const { level, safeDays } = classifyInventorySales(sales, basis)!
  const rawDemand = finite(safeDays * dailySales)
  // Detail safety demand is an integer; retain the standalone overview's existing estimate.
  const safetyDemand = netSalesLast7Days === undefined ? rawDemand : Math.round(rawDemand)
  const need = Math.max(0, safetyDemand - stock), nearest = Math.round(need)
  // Avoid buying an extra unit for floating-point residue such as 20.000000000000018.
  const stableNeed = nearest > 0 && Math.abs(need - nearest) <= Number.EPSILON * Math.max(1, need) * 8 ? nearest : need
  return { salesLast7Days: sales, grossDailySales, dailySales, returnRate, level,
    safeDays, safetyDemand, theoreticalStock: stock, replenishmentUnits: finite(Math.ceil(stableNeed)) }
}

export async function readInventoryNeeds(executor: Pick<PoolConnection, 'query'>, basis: InventoryBasis) {
  const [bounds] = await executor.query<RowDataPacket[]>('SELECT CAST(MAX(`统计日期`) AS CHAR) AS asOf FROM `参谋数据`')
  const asOf = bounds[0]?.asOf as string | null ?? null
  if (!asOf) return { asOf, returnRateWindow: null, styles: [], matchedStyles: 0, missingStyles: 0,
    reason: '参谋数据暂无淘宝销量，无法计算安全需求。' }

  const returnRateWindow = inventoryReturnWindow(asOf)
  const salesRequest = executor.query<RowDataPacket[]>(`SELECT TRIM(\`货号\`) AS styleCode,
    CAST(SUM(\`支付件数\`) AS CHAR) AS salesLast7Days FROM \`参谋数据\`
    WHERE \`统计日期\` BETWEEN DATE_SUB(?, INTERVAL 6 DAY) AND ?
      AND NULLIF(TRIM(\`货号\`),'') IS NOT NULL AND \`支付件数\` IS NOT NULL
    GROUP BY BINARY TRIM(\`货号\`), TRIM(\`货号\`)`, [asOf, asOf])
  // Keep the 30-day window on the date index instead of scanning the wide source table.
  const returnRateRequest = executor.query<RowDataPacket[]>(`SELECT TRIM(\`货号\`) AS styleCode,
    CAST(SUM(\`成功退款金额\`) AS CHAR) AS refundAmount, CAST(SUM(\`支付金额\`) AS CHAR) AS paymentAmount
    FROM \`参谋数据\` FORCE INDEX (idx_operations_date_product) WHERE \`统计日期\` BETWEEN ? AND ? AND NULLIF(TRIM(\`货号\`),'') IS NOT NULL
    GROUP BY BINARY TRIM(\`货号\`), TRIM(\`货号\`)`, [returnRateWindow.from, returnRateWindow.to])
  const fields = ['实际库存数', '采购在途数', '销退仓库存', '进货仓库存', '订单占有数', '销退在途数']
  const formula = fields.map(field => `${field === '订单占有数' ? '-' : '+'} COALESCE(\`${field}\`,0)`).join(' ')
  const stocksRequest = executor.query<RowDataPacket[]>(`SELECT TRIM(\`款式编码\`) AS styleCode,
    CAST(SUM(CASE WHEN ${fields.map(field => `\`${field}\` IS NOT NULL`).join(' OR ')}
      THEN CAST(0 AS DECIMAL(40,4)) ${formula} END) AS CHAR) AS theoreticalStock
    FROM \`商品库存\` WHERE NULLIF(TRIM(\`款式编码\`),'') IS NOT NULL
    GROUP BY BINARY TRIM(\`款式编码\`), TRIM(\`款式编码\`)`)
  const [[sales], [stocks], [returns]] = await Promise.all([salesRequest, stocksRequest, returnRateRequest])
  const byStyle = new Map(sales.map(row => [String(row.styleCode), finite(row.salesLast7Days)]))
  const nullableNumber = (value: unknown) => value === null ? null : finite(value)
  const byReturn = new Map(returns.map(row => [String(row.styleCode), estimateInventoryReturnRate(nullableNumber(row.refundAmount), nullableNumber(row.paymentAmount))]))
  const styles: Array<ReturnType<typeof calculateInventoryNeed> & { styleCode: string;
    returnRateSource: 'consult-amount' | 'default-zero'; rawReturnRate: number | null; returnRateAdjusted: boolean }> = []
  for (const stock of stocks) {
    const styleCode = String(stock.styleCode), quantity = byStyle.get(styleCode)
    if (quantity === undefined || stock.theoreticalStock === null) continue
    const refund = byReturn.get(styleCode) ?? estimateInventoryReturnRate(null, null)
    styles.push({ styleCode, ...calculateInventoryNeed(quantity, finite(stock.theoreticalStock), basis, refund.rate),
      returnRateSource: refund.source, rawReturnRate: refund.rawRate, returnRateAdjusted: refund.adjusted })
  }
  const missingStyles = stocks.length - styles.length
  const start = new Date(asOf + 'T00:00:00Z')
  start.setUTCDate(start.getUTCDate() - 6)
  const window = `淘宝统计区间：${start.toISOString().slice(0, 10)}至${asOf}。退货率观察区间：${returnRateWindow.from}至${returnRateWindow.to}。`
  const amountStyles = styles.filter(style => style.returnRateSource === 'consult-amount').length
  const zeroStyles = styles.length - amountStyles
  const adjustedStyles = styles.filter(style => style.returnRateAdjusted).length
  const returnReason = `当前无渠道销售/退货数量明细，${amountStyles}款采用参谋金额退款比估算，${zeroStyles}款无可用比率按0计算。${adjustedStyles ? `${adjustedStyles}款金额比越界，计算用比率限制在0至100%。` : ''}`
  const reason = !styles.length ? '没有同时具备淘宝近7天销量与理论库存的款式，无法计算需补数量。'
    : `按${styles.length}款计算。${missingStyles ? `另有${missingStyles}款缺少对应淘宝销量或理论库存，未纳入补货计算。` : ''}`
  return { asOf, returnRateWindow, styles, matchedStyles: styles.length, missingStyles, reason: window + reason + returnReason }
}
