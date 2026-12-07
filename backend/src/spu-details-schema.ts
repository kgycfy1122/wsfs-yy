import type { Pool, RowDataPacket } from 'mysql2/promise'

/** DDL is not transactional; validate keys before renaming and allow a safe retry after a rename. */
export async function applySpuDetailsSchema(executor: Pick<Pool, 'query'>, sql: string) {
  const [tables] = await executor.query<RowDataPacket[]>("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('商品信息','SPU明细')")
  const old = tables.some(row => String(row.name) === '商品信息'), current = tables.some(row => String(row.name).toLowerCase() === 'spu明细')
  if (old === current) throw new Error('SPU明细迁移表状态不明确 未修改数据')
  if (old) {
    const [rows] = await executor.query<RowDataPacket[]>("SELECT COUNT(*) total,COUNT(DISTINCT BINARY `款号`) uniqueStyles,SUM(`款号` IS NULL OR TRIM(`款号`)='') blanks FROM `商品信息`")
    if (Number(rows[0]!.total) !== Number(rows[0]!.uniqueStyles) || Number(rows[0]!.blanks)) throw new Error('商品信息存在空款号或重复款号 请先核对 未修改数据')
    await executor.query(sql.slice(0, sql.indexOf(';')))
  }
  const [columns] = await executor.query<RowDataPacket[]>('SHOW COLUMNS FROM `SPU明细`')
  if (columns.some(row => row.Field === '商品ID')) await executor.query(sql.slice(sql.indexOf(';') + 1).trim())
  else if (columns.map(row => row.Field).sort().join('|') !== ['款号', '上新日期', '产品类目', '季节', '更新时间'].sort().join('|') || !columns.some(row => row.Field === '款号' && row.Key === 'PRI')) throw new Error('SPU明细结构不符 请检查迁移状态')
}
