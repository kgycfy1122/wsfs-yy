import type { PoolConnection, ResultSetHeader } from 'mysql2/promise'

// The caller holds the inventory-upload lock and commits this with the imported rows.
export async function appendInventoryProductStyles(connection: Pick<PoolConnection, 'query'>) {
  const [result] = await connection.query<ResultSetHeader>(`INSERT IGNORE INTO \`SPU明细\` (\`款号\`)
    SELECT source.style FROM (
      SELECT DISTINCT TRIM(\`款式编码\`) COLLATE utf8mb4_0900_bin AS style
      FROM \`商品库存\` WHERE \`款式编码\` IS NOT NULL AND TRIM(\`款式编码\`) <> ''
    ) source
    WHERE NOT EXISTS (SELECT 1 FROM \`SPU明细\` existing WHERE existing.\`款号\` = source.style)
    ORDER BY source.style`)
  return result.affectedRows
}
