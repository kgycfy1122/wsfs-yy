import type { RowDataPacket } from 'mysql2'
import type { PoolConnection } from 'mysql2/promise'
import { database } from './db.js'

const sourceFields = {
  actualStock: '实际库存数',
  orderOccupied: '订单占有数',
  purchaseInTransit: '采购在途数',
  returnInTransit: '销退在途数',
  incomingStock: '进货仓库存',
  replenishmentUnits: '建议采购数',
  salesLast7Days: '7天销量',
} as const

export interface InventoryMetric {
  value: number | null
  populatedRows: number
  reason: string | null
}

function aggregateNumber(value: unknown): number {
  if (value === null || value === undefined || value === '') throw new Error('库存统计返回无效数值')
  const number = Number(value)
  if (!Number.isFinite(number) || Math.abs(number) > Number.MAX_SAFE_INTEGER) throw new Error('库存统计数值超出安全范围')
  return number
}

export async function readInventoryOverview(executor: Pick<PoolConnection, 'query'> = database) {
  const aggregates = Object.entries(sourceFields).flatMap(([key, field]) => [
    `SUM(\`${field}\`) AS \`${key}Value\``,
    `COUNT(\`${field}\`) AS \`${key}Rows\``,
  ])
  const [rows] = await executor.query<RowDataPacket[]>(`SELECT
    COUNT(*) AS skuCount,
    COUNT(DISTINCT CASE WHEN TRIM(\`款式编码\`) <> '' THEN \`款式编码\` END) AS styleCount,
    DATE_FORMAT(MAX(\`库存更新时间\`), '%Y-%m-%d %H:%i:%s') AS stockUpdatedAt,
    DATE_FORMAT(MAX(\`修改时间\`), '%Y-%m-%d %H:%i:%s') AS updatedAt,
    COUNT(DISTINCT CASE WHEN \`建议采购数\` > 0 AND TRIM(\`款式编码\`) <> '' THEN \`款式编码\` END) AS replenishmentStyles,
    COUNT(CASE WHEN \`建议采购数\` > 0 AND (\`款式编码\` IS NULL OR TRIM(\`款式编码\`) = '') THEN 1 END) AS missingReplenishmentStyles,
    ${aggregates.join(', ')}
    FROM \`商品库存表\``)
  const row = rows[0]
  if (!row) throw new Error('未取得库存统计结果')

  function measure(key: keyof typeof sourceFields): InventoryMetric {
    const populatedRows = aggregateNumber(row[`${key}Rows`])
    return {
      value: populatedRows ? aggregateNumber(row[`${key}Value`]) : null,
      populatedRows,
      reason: populatedRows ? null : `商品库存表的“${sourceFields[key]}”暂无数据。`,
    }
  }
  function pending(reason: string): InventoryMetric {
    return { value: null, populatedRows: 0, reason }
  }

  const recommendations = measure('replenishmentUnits')
  const recommendedStyles: InventoryMetric = aggregateNumber(row.missingReplenishmentStyles) > 0
    ? pending('部分建议采购记录缺少款式编码，暂不能统计需补款数。')
    : { value: recommendations.populatedRows ? aggregateNumber(row.replenishmentStyles) : null,
      populatedRows: recommendations.populatedRows, reason: recommendations.reason }

  return {
    source: {
      table: '商品库存表' as const,
      skuCount: aggregateNumber(row.skuCount),
      styleCount: aggregateNumber(row.styleCount),
      inventorySkuCount: aggregateNumber(row.actualStockRows),
      stockUpdatedAt: row.stockUpdatedAt as string | null,
      updatedAt: row.updatedAt as string | null,
    },
    stock: {
      actualStock: measure('actualStock'),
      orderOccupied: measure('orderOccupied'),
      purchaseInTransit: measure('purchaseInTransit'),
      returnInTransit: measure('returnInTransit'),
      incomingStock: measure('incomingStock'),
      theoreticalStock: pending('商品库存表没有理论库存字段，计算公式待确认。'),
    },
    replenishment: {
      matchedStyles: pending('匹配款数的匹配范围和关联规则待确认。'),
      replenishmentStyles: recommendedStyles,
      replenishmentUnits: recommendations,
      outOfStockStyles: pending('缺货款数的判定规则待确认，不将零库存直接判定为缺货。'),
      salesLast7Days: measure('salesLast7Days'),
    },
  }
}
