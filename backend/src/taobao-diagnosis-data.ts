import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { shiftDate } from './taobao-data.js'

// Eligibility metadata comes from the maintained registry, not a gallery selection or legacy SPU table.
export async function loadTaobaoDiagnosisRows(connection: PoolConnection, asOf: string) {
  const [identifiers] = await connection.query<RowDataPacket[]>(`SELECT \`商品ID\` AS id
    FROM \`参谋数据\` WHERE TRIM(\`商品ID\`) <> '' GROUP BY \`商品ID\` HAVING MIN(\`统计日期\`) <= ?`, [asOf])
  const [information] = await connection.query<RowDataPacket[]>(`SELECT \`商品ID\` AS id,
    CAST(\`上新日期\` AS CHAR) AS arrival_date, \`淘宝类目\` AS category, \`季节\` AS season FROM \`运营商品信息\``)
  const infoById = new Map(information.map(row => [String(row.id), row]))
  const [recent] = await connection.query<RowDataPacket[]>(`SELECT \`商品ID\` AS id,
    SUM(CASE WHEN \`统计日期\` >= ? THEN \`支付金额\` END) AS d7_revenue,
    SUM(CASE WHEN \`统计日期\` >= ? THEN \`商品访客数\` END) AS d7_visitors,
    SUM(CASE WHEN \`统计日期\` <= ? THEN \`支付金额\` END) AS previous7_revenue
    FROM \`参谋数据\` WHERE \`统计日期\` BETWEEN ? AND ? GROUP BY \`商品ID\``,
  [shiftDate(asOf, -6), shiftDate(asOf, -6), shiftDate(asOf, -7), shiftDate(asOf, -13), asOf])
  const recentById = new Map(recent.map(row => [String(row.id), row]))
  // Only the first-seven-day revenue is used, and only inside the bag-three launch window.
  const launched = information.filter(row => row.arrival_date && String(row.arrival_date) <= asOf
    && String(row.arrival_date) >= shiftDate(asOf, -29))
  const launchById = new Map<string, unknown>()
  for (let offset = 0; offset < launched.length; offset += 200) {
    const batch = launched.slice(offset, offset + 200)
    const [sales] = await connection.query<RowDataPacket[]>(`SELECT \`商品ID\` AS id, SUM(\`支付金额\`) AS revenue
      FROM \`参谋数据\` WHERE ${batch.map(() => '(\`商品ID\` = ? AND \`统计日期\` BETWEEN ? AND ?)').join(' OR ')} GROUP BY \`商品ID\``,
    batch.flatMap(row => [row.id, row.arrival_date, [shiftDate(String(row.arrival_date), 6), asOf].sort()[0]]))
    for (const row of sales) launchById.set(String(row.id), row.revenue)
  }
  const rows: Record<string, unknown>[] = identifiers.map(row => ({ id: String(row.id), arrival_date: null, category: null, season: null,
    ...recentById.get(String(row.id)), ...infoById.get(String(row.id)), new7_revenue: launchById.get(String(row.id)) ?? null }))
  return { asOf, rows, promotions: [] as Record<string, unknown>[] }
}
