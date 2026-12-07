import type { RowDataPacket } from 'mysql2'
import type { PoolConnection } from 'mysql2/promise'
import { database } from './db.js'
import { calculateInventoryNeed, readInventoryNeeds, type InventoryBasis } from './inventory-replenishment.js'

const sourceFields = {
  actualStock: '实际库存数',
  orderOccupied: '订单占有数',
  purchaseInTransit: '采购在途数',
  returnInTransit: '销退在途数',
  incomingStock: '进货仓库存',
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

export async function readInventoryOverview(executor: Pick<PoolConnection, 'query'> = database, basis: InventoryBasis = 'daily') {
  const aggregates = Object.entries(sourceFields).flatMap(([key, field]) => [
    `SUM(\`${field}\`) AS \`${key}Value\``,
    `COUNT(\`${field}\`) AS \`${key}Rows\``,
  ])
  const theoreticalFields = ['实际库存数', '采购在途数', '销退仓库存', '进货仓库存', '订单占有数', '销退在途数']
  const theoreticalFormula = theoreticalFields.map(field => `${field === '订单占有数' ? '-' : '+'} COALESCE(\`${field}\`, 0)`).join(' ')
  aggregates.push(`SUM(CAST(0 AS DECIMAL(40, 4)) ${theoreticalFormula}) AS theoreticalStockValue`,
    `COUNT(CASE WHEN ${theoreticalFields.map(field => `\`${field}\` IS NOT NULL`).join(' OR ')} THEN 1 END) AS theoreticalStockRows`)
  const overviewRequest = executor.query<RowDataPacket[]>(`SELECT
    COUNT(*) AS skuCount,
    COUNT(DISTINCT CASE WHEN TRIM(\`款式编码\`) <> '' THEN TRIM(\`款式编码\`) END) AS styleCount,
    COUNT(CASE WHEN TRIM(\`款式编码\`) <> '' THEN 1 END) AS styleRows,
    DATE_FORMAT(MAX(\`库存更新时间\`), '%Y-%m-%d %H:%i:%s') AS stockUpdatedAt,
    DATE_FORMAT(MAX(\`修改时间\`), '%Y-%m-%d %H:%i:%s') AS updatedAt,
    COUNT(DISTINCT CASE WHEN \`建议采购数\` > 0 AND TRIM(\`款式编码\`) <> '' THEN TRIM(\`款式编码\`) END) AS outOfStockStyles,
    COUNT(CASE WHEN \`建议采购数\` > 0 AND (\`款式编码\` IS NULL OR TRIM(\`款式编码\`) = '') THEN 1 END) AS missingOutOfStockStyles,
    COUNT(\`建议采购数\`) AS recommendationRows,
    ${aggregates.join(', ')}
    FROM \`商品库存\``)
  const [[rows], needs] = await Promise.all([overviewRequest, readInventoryNeeds(executor, basis)])
  const row = rows[0]
  if (!row) throw new Error('未取得库存统计结果')

  function measure(key: keyof typeof sourceFields | 'theoreticalStock'): InventoryMetric {
    const populatedRows = aggregateNumber(row[`${key}Rows`])
    return {
      value: populatedRows ? aggregateNumber(row[`${key}Value`]) : null,
      populatedRows,
      reason: populatedRows ? null : `商品库存的“${key === 'theoreticalStock' ? '理论库存计算项' : sourceFields[key]}”暂无数据。`,
    }
  }
  function pending(reason: string): InventoryMetric {
    return { value: null, populatedRows: 0, reason }
  }

  const recommendationRows = aggregateNumber(row.recommendationRows)
  const outOfStockStyles: InventoryMetric = aggregateNumber(row.missingOutOfStockStyles) > 0
    ? pending('部分建议采购数大于0的记录缺少款式编码，暂不能统计缺货款数。')
    : { value: recommendationRows ? aggregateNumber(row.outOfStockStyles) : null,
      populatedRows: recommendationRows, reason: recommendationRows ? null : '商品库存的“建议采购数”暂无数据。' }
  const needMetric = (value: number): InventoryMetric => ({ value: needs.matchedStyles ? aggregateNumber(value) : null,
    populatedRows: needs.matchedStyles, reason: needs.reason })
  const needMetrics = (mode: InventoryBasis) => {
    const units = needs.styles.map(style => calculateInventoryNeed(style.salesLast7Days, style.theoreticalStock, mode, style.returnRate).replenishmentUnits)
    return { replenishmentStyles: needMetric(units.filter(value => value > 0).length),
      replenishmentUnits: needMetric(units.reduce((total, value) => total + value, 0)) }
  }
  const replenishmentByBasis = { daily: needMetrics('daily'), promotion: needMetrics('promotion') }

  return {
    replenishmentBasis: basis,
    replenishmentByBasis,
    taobaoSalesAsOf: needs.asOf,
    returnRateWindow: needs.returnRateWindow,
    source: {
      table: '商品库存' as const,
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
      theoreticalStock: measure('theoreticalStock'),
    },
    replenishment: {
      matchedStyles: { value: aggregateNumber(row.styleCount), populatedRows: aggregateNumber(row.styleRows), reason: null },
      ...replenishmentByBasis[basis],
      outOfStockStyles,
      salesLast7Days: measure('salesLast7Days'),
    },
  }
}
