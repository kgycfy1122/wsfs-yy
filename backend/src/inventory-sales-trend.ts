import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

export const inventoryTaobaoChannel = "(TRIM(`渠道`)='淘宝' OR TRIM(`渠道`) LIKE '淘宝-%')"

export function inventoryDailySales(netSales: string | number | null | undefined) {
  if (netSales === null || netSales === undefined) return null
  const quantity = Number(netSales)
  return Number.isSafeInteger(quantity) ? quantity / 7 : null
}

export function inventoryActualDays(stock: string | number | null | undefined, dailySales: number | null) {
  if (stock === null || stock === undefined || dailySales === null || dailySales <= 0) return null
  const quantity = Number(stock)
  return Number.isFinite(quantity) && Math.abs(quantity) <= Number.MAX_SAFE_INTEGER ? quantity / dailySales : null
}

export function taobaoNetSalesAggregation(selected = false) {
  return `SELECT TRIM(\`商品编码\`) AS salesCode, CAST(SUM(\`净销量\`) AS CHAR) AS netSalesLast7Days
    FROM \`聚水潭销售\` WHERE ${inventoryTaobaoChannel} AND \`日期\` BETWEEN ? AND ?
      AND NULLIF(TRIM(\`商品编码\`),'') IS NOT NULL ${selected ? 'AND BINARY TRIM(`商品编码`) IN (?)' : ''}
    GROUP BY BINARY TRIM(\`商品编码\`), TRIM(\`商品编码\`)`
}

export async function readInventorySkuTaobaoNetSales(executor: Pick<PoolConnection, 'query'>,
  window: Awaited<ReturnType<typeof readInventorySalesWindow>>, codes: string[]) {
  if (!window.asOf || !codes.length) return new Map<string, string | null>()
  const [rows] = await executor.query<RowDataPacket[]>(taobaoNetSalesAggregation(true), [window.dates[0], window.asOf, codes])
  return new Map(rows.map(row => [String(row.salesCode), row.netSalesLast7Days as string | null]))
}

export async function readInventorySalesWindow(executor: Pick<PoolConnection, 'query'>) {
  const [bounds] = await executor.query<RowDataPacket[]>(`SELECT CAST(MAX(\`日期\`) AS CHAR) AS asOf FROM \`聚水潭销售\` WHERE ${inventoryTaobaoChannel}`)
  const asOf = bounds[0]?.asOf as string | null ?? null
  const dates = asOf ? Array.from({ length: 7 }, (_, index) => {
    const date = new Date(asOf + 'T00:00:00Z'); date.setUTCDate(date.getUTCDate() + index - 6)
    return date.toISOString().slice(0, 10)
  }) : []
  return { asOf, dates }
}

export function taobaoSalesAggregation(selected = false) {
  return `SELECT TRIM(\`商品编码\`) AS salesCode, CAST(SUM(\`销售数量\`) AS CHAR) AS taobaoSales
    FROM \`聚水潭销售\` WHERE ${inventoryTaobaoChannel} AND \`日期\` BETWEEN ? AND ?
      AND NULLIF(TRIM(\`商品编码\`),'') IS NOT NULL ${selected ? 'AND BINARY TRIM(`商品编码`) IN (?)' : ''}
    GROUP BY BINARY TRIM(\`商品编码\`), TRIM(\`商品编码\`)`
}

export async function readInventorySkuTaobaoSales(executor: Pick<PoolConnection, 'query'>,
  window: Awaited<ReturnType<typeof readInventorySalesWindow>>, codes: string[]) {
  if (!window.asOf || !codes.length) return new Map<string, string | null>()
  const [rows] = await executor.query<RowDataPacket[]>(taobaoSalesAggregation(true), [window.dates[0], window.asOf, codes])
  return new Map(rows.map(row => [String(row.salesCode), row.taobaoSales as string | null]))
}

export async function readInventorySalesTrend(executor: Pick<PoolConnection, 'query'>) {
  const { asOf, dates } = await readInventorySalesWindow(executor)
  const byStyle = new Map<string, number[]>()
  const netByStyle = new Map<string, string>()
  if (!asOf) return { asOf, dates, byStyle, netByStyle }
  const [rows] = await executor.query<RowDataPacket[]>(`SELECT TRIM(\`款式编码\`) AS styleCode,
    CAST(\`日期\` AS CHAR) AS date, CAST(SUM(\`销售数量\`) AS CHAR) AS quantity,
    CAST(SUM(\`净销量\`) AS CHAR) AS netQuantity
    FROM \`聚水潭销售\` WHERE ${inventoryTaobaoChannel} AND \`日期\` BETWEEN ? AND ?
      AND NULLIF(TRIM(\`款式编码\`),'') IS NOT NULL
    GROUP BY BINARY TRIM(\`款式编码\`), TRIM(\`款式编码\`), \`日期\``, [dates[0], asOf])
  for (const row of rows) {
    const style = String(row.styleCode)
    if (row.netQuantity !== null) netByStyle.set(style, (BigInt(netByStyle.get(style) ?? '0') + BigInt(row.netQuantity)).toString())
    if (row.quantity === null) continue
    const quantity = Number(row.quantity), day = dates.indexOf(String(row.date))
    if (!Number.isSafeInteger(quantity)) throw new Error('聚水潭销售趋势数量超出安全整数范围')
    if (day < 0) continue
    const values = byStyle.get(style) ?? Array<number>(7).fill(0)
    values[day] = quantity; byStyle.set(style, values)
  }
  return { asOf, dates, byStyle, netByStyle }
}
