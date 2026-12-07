import { createHash } from 'node:crypto'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

const promotionFields = ['日期', '场景名字', '计划名字', '商品ID', '花费', '平均点击花费', '加购成本', '投入产出比', '加购率', '总购物车数', '直接购物车数', '点击率', '点击量', '点击转化率', '总成交笔数', '直接成交笔数', '总成交金额', '成交新客占比', '成交新客数', '成交人数', '展现量', '直接成交金额']
const operationsFields = ['统计日期', '商品ID', '商品名称', '货号', '商品状态', '商品访客数', '商品浏览量', '商品收藏人数', '商品加购件数', '商品加购人数', '下单买家数', '下单件数', '下单金额', '下单转化率', '支付买家数', '支付件数', '支付金额', '商品支付转化率', '支付新买家数', '支付老买家数', '老买家支付金额', '访客平均价值', '成功退款金额', '年累计支付金额', '月累计支付金额', '月累计支付件数']
const quote = (name: string) => '`' + name + '`'

interface RecordValues { values: Array<string | null> }
const projection = (fields: string[]) => fields.map((field, index) => `CAST(${quote(field)} AS CHAR) AS v${index}`).join(', ')
const fromRow = (row: RowDataPacket, fields: string[]): RecordValues => ({ values: fields.map((_field, i) => row[`v${i}`] as string | null) })
export const operationsKey = (values: Array<string | null>) => createHash('sha256').update(JSON.stringify([values[1], values[0]])).digest('hex')

export async function promotionRecords(connection: PoolConnection, values: Array<Array<string | null>>) {
  if (!values.length) return []
  const present = values.filter(row => row[4] !== null).map(row => [row[3],row[0],row[1],row[2],row[4]])
  const missing = values.filter(row => row[4] === null).map(row => [row[3],row[0],row[1],row[2]])
  const clauses: string[] = [], params: unknown[] = []
  if (present.length) { clauses.push('(`商品ID`,`日期`,`场景名字`,`计划名字`,`花费`) IN (?)'); params.push(present) }
  if (missing.length) { clauses.push('(`花费` IS NULL AND (`商品ID`,`日期`,`场景名字`,`计划名字`) IN (?))'); params.push(missing) }
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT ${projection(promotionFields)} FROM \`推广数据\` WHERE ${clauses.join(' OR ')} FOR UPDATE`, params)
  return rows.map((row) => fromRow(row, promotionFields).values)
}

export async function operationRecords(connection: PoolConnection, values: Array<Array<string | null>>) {
  const keys = values.map((row) => [row[1], row[0]])
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT ${projection(operationsFields)} FROM \`参谋数据\` WHERE (\`商品ID\`, \`统计日期\`) IN (?) FOR UPDATE`, [keys])
  return new Map(rows.map((row) => {
    const state = fromRow(row, operationsFields)
    return [operationsKey(state.values), state]
  }))
}

