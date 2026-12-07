import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { inventoryTaobaoChannel } from './inventory-sales-trend.js'

const businessDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function inventoryYesterday(now = new Date()) {
  const parts = Object.fromEntries(businessDate.formatToParts(now).map(part => [part.type, part.value]))
  const date = new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

export function otherSalesAggregation(mode: 'spu' | 'sku', selected = false) {
  const field = mode === 'spu' ? '`款式编码`' : '`商品编码`'
  return `SELECT TRIM(${field}) AS salesCode, CAST(SUM(\`销售数量\`) AS CHAR) AS otherSales
    FROM \`聚水潭销售\` WHERE \`日期\`=? AND NULLIF(TRIM(\`渠道\`),'') IS NOT NULL
      AND NOT ${inventoryTaobaoChannel} AND NULLIF(TRIM(${field}),'') IS NOT NULL
      ${selected ? `AND BINARY TRIM(${field}) IN (?)` : ''}
    GROUP BY BINARY TRIM(${field}), TRIM(${field})`
}

export async function readInventoryOtherSales(executor: Pick<PoolConnection, 'query'>,
  mode: 'spu' | 'sku', date: string, codes?: string[]) {
  if (codes && !codes.length) return new Map<string, string | null>()
  const [rows] = await executor.query<RowDataPacket[]>(otherSalesAggregation(mode, Boolean(codes)), codes ? [date, codes] : [date])
  return new Map(rows.map(row => [String(row.salesCode), row.otherSales as string | null]))
}
