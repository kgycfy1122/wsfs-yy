import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { numberValue, shiftDate } from './taobao-data.js'

type Range = 'yesterday' | 'd7' | 'd15' | 'd30' | 'new7' | 'new30'
interface PlanMetrics {
  spend: number | null
  revenue: number | null
  totalRevenue: number | null
  carts: number | null
  clicks: number | null
  impressions: number | null
  recordCount: number
}
export interface TaobaoPromotionPlan {
  name: string
  channel: 'crowd' | 'keyword'
  metrics: Record<Range, PlanMetrics>
}

export async function loadTaobaoPromotionPlans(connection: PoolConnection, asOf: string | null, productIds: string[]) {
  const result = new Map<string, TaobaoPromotionPlan[]>()
  if (!asOf || !productIds.length) return result
  const ids = new Set(productIds)
  const ranges = { yesterday: asOf, d7: shiftDate(asOf, -6), d15: shiftDate(asOf, -14), d30: shiftDate(asOf, -29) }
  const fields = { spend: '花费', revenue: '直接成交金额', totalRevenue: '总成交金额', carts: '总购物车数', clicks: '点击量', impressions: '展现量' }
  const sums = (conditions: Record<string, string>) => Object.entries(conditions).flatMap(([range, condition]) => [
    ...Object.entries(fields).map(([key, field]) => `SUM(CASE WHEN ${condition} THEN p.\`${field}\` END) AS \`${range}_${key}\``),
    `COUNT(CASE WHEN ${condition} THEN 1 END) AS \`${range}_records\``,
  ])
  const conditions = Object.fromEntries(Object.entries(ranges).map(([range, start]) => [range, `p.\`日期\` BETWEEN '${start}' AND '${asOf}'`]))
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT p.\`商品ID\` AS id,
    p.\`场景名字\` AS scene, p.\`计划名字\` AS plan, ${sums(conditions).join(', ')}
    FROM \`推广数据\` p WHERE p.\`日期\` BETWEEN ? AND ? AND p.\`商品ID\` IN (?)
      AND p.\`场景名字\` IN ('人群推广', '关键词推广')
    GROUP BY p.\`商品ID\`, p.\`场景名字\`, p.\`计划名字\``, [ranges.d30, asOf, [...ids]])
  const [launchRows] = await connection.query<RowDataPacket[]>(`SELECT i.\`商品ID\` AS id,
    p.\`场景名字\` AS scene, p.\`计划名字\` AS plan,
    ${sums({ new7: 'p.`日期` <= DATE_ADD(i.`上新日期`, INTERVAL 6 DAY)', new30: 'TRUE' }).join(', ')}
    FROM \`运营商品信息\` i JOIN \`推广数据\` p ON p.\`商品ID\`=i.\`商品ID\`
      AND p.\`日期\` BETWEEN i.\`上新日期\` AND LEAST(DATE_ADD(i.\`上新日期\`,INTERVAL 29 DAY),?)
    WHERE i.\`商品ID\` IN (?) AND i.\`上新日期\`<=? AND p.\`场景名字\` IN ('人群推广','关键词推广')
    GROUP BY i.\`商品ID\`,p.\`场景名字\`,p.\`计划名字\``, [asOf, [...ids], asOf])
  const byPlan = new Map<string, TaobaoPromotionPlan>()
  const allRanges: Range[] = ['yesterday', 'd7', 'd15', 'd30', 'new7', 'new30']
  const emptyMetrics = (): PlanMetrics => ({ spend: null, revenue: null, totalRevenue: null, carts: null, clicks: null, impressions: null, recordCount: 0 })
  for (const row of [...rows, ...launchRows]) {
    const id = String(row.id)
    if (!ids.has(id)) continue
    const key = JSON.stringify([id, row.scene, row.plan])
    let plan = byPlan.get(key)
    if (!plan) {
      plan = { name: String(row.plan ?? ''), channel: row.scene === '人群推广' ? 'crowd' : 'keyword',
        metrics: Object.fromEntries(allRanges.map(range => [range, emptyMetrics()])) as Record<Range, PlanMetrics> }
      byPlan.set(key, plan)
      const plans = result.get(id) ?? []
      plans.push(plan)
      result.set(id, plans)
    }
    for (const range of allRanges) if (range + '_records' in row) {
      plan.metrics[range] = { spend: numberValue(row[range + '_spend']), revenue: numberValue(row[range + '_revenue']),
        totalRevenue: numberValue(row[range + '_totalRevenue']), carts: numberValue(row[range + '_carts']),
        clicks: numberValue(row[range + '_clicks']), impressions: numberValue(row[range + '_impressions']), recordCount: Number(row[range + '_records']) }
    }
  }
  return result
}
