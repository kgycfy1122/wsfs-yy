import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

export function netSalesAggregation(mode: 'spu' | 'sku', selected = false) {
  const field = mode === 'spu' ? '`款式编码`' : '`商品编码`'
  return `SELECT TRIM(${field}) AS salesCode, CAST(SUM(\`净销量\`) AS CHAR) AS totalSales,
    CAST(CAST(SUM(\`退货数量\`) AS DECIMAL(65,12)) / NULLIF(SUM(\`销售数量\`),0) AS DECIMAL(40,12)) AS returnRate
    FROM \`聚水潭销售\` WHERE NULLIF(TRIM(${field}),'') IS NOT NULL
    ${selected ? `AND BINARY TRIM(${field}) IN (?)` : ''}
    GROUP BY BINARY TRIM(${field}), TRIM(${field})`
}

export async function readInventoryNetSales(executor: Pick<PoolConnection, 'query'>, mode: 'spu' | 'sku', codes?: string[]) {
  if (codes && !codes.length) return new Map<string, { totalSales: string | null; returnRate: number | null }>()
  const [rows] = await executor.query<RowDataPacket[]>(netSalesAggregation(mode, Boolean(codes)), codes ? [codes] : [])
  return new Map(rows.map(row => [String(row.salesCode), { totalSales: row.totalSales as string | null,
    returnRate: row.returnRate === null ? null : Number(row.returnRate) }]))
}
