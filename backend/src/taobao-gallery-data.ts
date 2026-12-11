import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { loadTaobaoRows, salesFields, promotionFields, shiftDate } from './taobao-data.js'
import { loadTaobaoPromotionPlans } from './taobao-promotion-plans.js'

type DataRow = Record<string, unknown>
const quote = (name: string) => '`' + name + '`'

// The gallery registry owns the product set and maintained information fields.
// Advisor-only and promotion-only products must not create additional gallery cards.
export async function loadTaobaoGalleryRows(connection: PoolConnection, requestedDate?: string) {
  const [information] = await connection.query<RowDataPacket[]>(`SELECT
    \`商品ID\` AS id, \`货号\` AS product_no, CAST(\`上新日期\` AS CHAR) AS arrival_date,
    \`季节\` AS season, \`图片\` AS image, \`淘宝类目\` AS category,
    \`SPU运营状态\` AS spu_operation_status, \`一口价\` AS price, \`设计师\` AS designer,
    \`合作级别\` AS cooperation_level,
    NULL AS product_category
    FROM \`运营商品信息\` WHERE TRIM(\`商品ID\`) <> '' ORDER BY \`商品ID\``)
  if (!information.length) {
    const [bounds] = await connection.query<RowDataPacket[]>(
      'SELECT CAST(MAX(`统计日期`) AS CHAR) AS as_of FROM `参谋数据`' + (requestedDate ? ' WHERE `统计日期` <= ?' : ''), requestedDate ? [requestedDate] : [],
    )
    return { asOf: (bounds[0]?.as_of as string | null) ?? null, rows: [] as DataRow[], promotions: [] as DataRow[] }
  }

  const source = await loadTaobaoRows(connection, requestedDate, information.map(row => String(row.id)))
  const promotionPlans = await loadTaobaoPromotionPlans(connection, source.asOf, information.map(row => String(row.id)))
  const metrics = new Map(source.rows.map(row => [String(row.id), row]))
  const rows = information.map(row => ({ ...metrics.get(String(row.id)), ...row,
    promotion_plans: promotionPlans.get(String(row.id)) ?? [] })) as DataRow[]
  const ids = new Set(rows.map(row => String(row.id)))
  const promotions = source.promotions.filter(row => ids.has(String(row.id)))
  if (!source.asOf || !information.some(row => row.arrival_date)) {
    return { asOf: source.asOf, rows, promotions }
  }

  // Launch windows may precede the recent 30-day scan. Query their complete, non-overlapping
  // per-product date ranges separately, capped at the available statistics date.
  const launchSums = (fields: Record<string, string>, alias: string, date: string) =>
    ([7, 30] as const).flatMap(days => Object.entries(fields).map(([key, field]) =>
      `SUM(CASE WHEN ${alias}.${quote(date)} <= DATE_ADD(i.\`上新日期\`, INTERVAL ${days - 1} DAY)
        THEN ${alias}.${quote(field)} END) AS ${quote(`new${days}_${key}`)}`))
  const ranges = information.flatMap(row => {
    const start = row.arrival_date as string | null
    if (!start || start > source.asOf! || !Number.isFinite(Date.parse(start + 'T00:00:00Z'))) return []
    return [{ id: String(row.id), start, end: [shiftDate(start, 29), source.asOf!].sort()[0]! }]
  })
  const launchSales: RowDataPacket[] = [], launchPromotions: RowDataPacket[] = []
  // Bound ID/date ranges let MySQL seek into each product's first 30 days. The registry join
  // still enforces exact IDs, and the batch constraint prevents overlap across ID collations.
  for (let offset = 0; offset < ranges.length; offset += 200) {
    const batch = ranges.slice(offset, offset + 200)
    const rangeValues = batch.flatMap(range => [range.id, range.start, range.end])
    const rangeCondition = (alias: string, date: string) => batch.map(() => `(${alias}.\`商品ID\` = ? AND ${alias}.${quote(date)} BETWEEN ? AND ?)`).join(' OR ')
    const [sales] = await connection.query<RowDataPacket[]>(`SELECT i.\`商品ID\` AS id,
    ${launchSums(salesFields, 'o', '统计日期').join(',\n    ')}
    FROM \`参谋数据\` o FORCE INDEX (PRIMARY) STRAIGHT_JOIN \`运营商品信息\` i ON o.\`商品ID\` = i.\`商品ID\`
      AND o.\`统计日期\` BETWEEN i.\`上新日期\` AND LEAST(DATE_ADD(i.\`上新日期\`, INTERVAL 29 DAY), ?)
    WHERE i.\`上新日期\` IS NOT NULL AND i.\`上新日期\` <= ?
      AND (${rangeCondition('o', '统计日期')}) AND i.\`商品ID\` IN (?)
    GROUP BY i.\`商品ID\``, [source.asOf, source.asOf, ...rangeValues, batch.map(range => range.id)])
    launchSales.push(...sales)

    const [promoted] = await connection.query<RowDataPacket[]>(`SELECT i.\`商品ID\` AS id,
    p.\`场景名字\` AS scene, CAST(MAX(p.\`更新时间\`) AS CHAR) AS launch_refreshed_at,
    ${launchSums(promotionFields, 'p', '日期').join(',\n    ')}
    FROM \`推广数据\` p STRAIGHT_JOIN \`运营商品信息\` i ON p.\`商品ID\` = i.\`商品ID\`
      AND p.\`日期\` BETWEEN i.\`上新日期\` AND LEAST(DATE_ADD(i.\`上新日期\`, INTERVAL 29 DAY), ?)
    WHERE i.\`上新日期\` IS NOT NULL AND i.\`上新日期\` <= ?
      AND p.\`场景名字\` IN ('人群推广', '关键词推广')
      AND (${rangeCondition('p', '日期')}) AND i.\`商品ID\` IN (?)
    GROUP BY i.\`商品ID\`, p.\`场景名字\``, [source.asOf, source.asOf, ...rangeValues, batch.map(range => range.id)])
    launchPromotions.push(...promoted)
  }
  const launchById = new Map(launchSales.map(row => [String(row.id), row]))
  for (const row of rows) Object.assign(row, launchById.get(String(row.id)))
  const promotionKey = (row: DataRow) => JSON.stringify([String(row.id), row.scene])
  const byPromotion = new Map(promotions.map(row => [promotionKey(row), row]))
  for (const launch of launchPromotions) {
    const key = promotionKey(launch)
    const row: DataRow = byPromotion.get(key) ?? { id: launch.id, scene: launch.scene }
    Object.assign(row, launch)
    row.refreshed_at = [row.refreshed_at, launch.launch_refreshed_at]
      .filter((value): value is string => typeof value === 'string' && Boolean(value)).sort().at(-1) ?? null
    byPromotion.set(key, row)
  }
  return { asOf: source.asOf, rows, promotions: [...byPromotion.values()] }
}
