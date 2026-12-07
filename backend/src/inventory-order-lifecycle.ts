import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
export function inventoryOrderDay(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)!.value).join('-')
}
export async function readInventoryOrderRevision(executor: Pick<PoolConnection, 'query'>, lock = false) {
  const [rows] = await executor.query<RowDataPacket[]>('SELECT CAST(revision AS CHAR) AS revision FROM `库存下单批次` WHERE id=1' + (lock ? ' FOR UPDATE' : ''))
  if (!rows.length) throw new Error('库存下单批次未初始化')
  return String(rows[0]!.revision)
}
/** Called inside the source import transaction, so rollback never expires an override. */
export async function resetInventoryOrderOverrides(executor: Pick<PoolConnection, 'query'>) {
  await executor.query('UPDATE `库存下单批次` SET revision=revision+1 WHERE id=1')
}
