import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'
import { inventoryOrderDay, readInventoryOrderRevision } from './inventory-order-lifecycle.js'

const fields = { minimumOrder: '起订量', orderQuantity: '整款下单数', remark: '备注' } as const
type Field = keyof typeof fields
type Value = string | number | null
export class InventoryOrderEntryError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

export function validateInventoryOrderEntry(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => !['styleCode', 'field', 'value', 'previous', 'token'].includes(key))) {
    throw new InventoryOrderEntryError(400, '填写格式无效')
  }
  const { styleCode, field, value, previous, token } = body as Record<string, unknown>
  if (token !== undefined && (typeof token !== 'string' || !/^\d+:\d{4}-\d{2}-\d{2}:\d+$/.test(token))) throw new InventoryOrderEntryError(400, '填写版本无效')
  if (typeof styleCode !== 'string' || !styleCode.trim() || styleCode.trim().length > 255 || /[\u0000-\u001f\u007f]/.test(styleCode)) {
    throw new InventoryOrderEntryError(400, '款式编码无效')
  }
  if (typeof field !== 'string' || !Object.hasOwn(fields, field)) throw new InventoryOrderEntryError(400, '该字段不可编辑')
  const validate = (input: unknown): Value => {
    if (input === null) return null
    if (field === 'minimumOrder') {
      if (typeof input === 'number' && Number.isSafeInteger(input) && input >= 0 && input <= 999999999) return String(input)
      if (typeof input !== 'string' || input.length > 255 || /[\u0000-\u001f\u007f]/.test(input)) {
        throw new InventoryOrderEntryError(400, '起订量最多255个字符')
      }
      return input.trim() || null
    }
    if (field === 'remark') {
      if (typeof input !== 'string' || input.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input)) {
        throw new InventoryOrderEntryError(400, '备注最多2000个字符')
      }
      return input.trim() || null
    }
    if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 0 || input > 999999999) {
      throw new InventoryOrderEntryError(400, '数量须为0至999999999之间的整数')
    }
    return input
  }
  return { styleCode: styleCode.trim(), field: field as Field, value: validate(value), previous: validate(previous), ...(token === undefined ? {} : { token: token as string }) }
}

export async function readInventoryOrderEntries(executor: Pick<PoolConnection, 'query'>) {
  const revision = await readInventoryOrderRevision(executor), day = inventoryOrderDay()
  const [rows] = await executor.query<RowDataPacket[]>('SELECT `款式编码` AS styleCode, CAST(`起订量` AS CHAR) AS minimumOrder, CAST(CASE WHEN `手工日期`=? AND `数据版本`=? THEN `整款下单数` END AS CHAR) AS orderQuantity, `备注` AS remark, CAST(`填写版本` AS CHAR) AS version FROM `库存下单填写`', [day, revision])
  return new Map(rows.map(row => [String(row.styleCode), {
    minimumOrder: row.minimumOrder as string | null, orderQuantity: row.orderQuantity as string | null, remark: row.remark as string | null,
    token: `${revision}:${day}:${row.version}`,
  }]))
}

export async function saveInventoryOrderEntry(input: ReturnType<typeof validateInventoryOrderEntry>, userId: string | undefined) {
  const [stocks] = await database.query<RowDataPacket[]>('SELECT 1 FROM `商品库存` WHERE BINARY TRIM(`款式编码`)=BINARY ? LIMIT 1', [input.styleCode])
  if (!stocks.length) throw new InventoryOrderEntryError(404, '库存款式不存在')
  const connection = await database.getConnection()
  try {
    await connection.beginTransaction()
    const revision = await readInventoryOrderRevision(connection, true), day = inventoryOrderDay()
    await connection.execute('INSERT INTO `库存下单填写` (`款式编码`) VALUES (?) ON DUPLICATE KEY UPDATE `款式编码`=`款式编码`', [input.styleCode])
    const [rows] = await connection.query<RowDataPacket[]>('SELECT CAST(`填写版本` AS CHAR) AS version FROM `库存下单填写` WHERE BINARY `款式编码`=BINARY ? FOR UPDATE', [input.styleCode])
    const token = `${revision}:${day}:${rows[0]!.version}`
    if (input.field === 'orderQuantity' && input.token !== undefined && token !== input.token) throw new InventoryOrderEntryError(409, '数据已更新 请刷新后重新编辑')
    const field = '`' + fields[input.field] + '`'
    const effective = input.field === 'orderQuantity' ? `CASE WHEN \`手工日期\`='${day}' AND \`数据版本\`=${revision} THEN ${field} END` : field
    const extras = input.field === 'orderQuantity' ? ',`手工日期`=?,`数据版本`=?' : ''
    const [result] = await connection.execute<ResultSetHeader>(`UPDATE \`库存下单填写\` SET ${field}=?,updated_by=?,\`填写版本\`=\`填写版本\`+1 ${extras}
      WHERE BINARY \`款式编码\`=BINARY ? AND BINARY (${effective}) <=> BINARY ?`,
    [input.value, userId ?? null, ...(input.field === 'orderQuantity' ? [day, revision] : []), input.styleCode, input.previous])
    if (result.affectedRows !== 1) throw new InventoryOrderEntryError(409, '该单元格已被其他人修改 请刷新后重新编辑')
    await connection.commit()
    return { styleCode: input.styleCode, field: input.field, value: input.value, token: `${revision}:${day}:${BigInt(rows[0]!.version) + 1n}` }
  } catch (error) { await connection.rollback(); throw error } finally { connection.release() }
}
