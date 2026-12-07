import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { config } from './config.js'
import { database } from './db.js'
import { redisClient } from './redis.js'
import { flushTaobaoSourceNotifications, notifyTaobaoSourceChanged } from './taobao-source-events.js'

type DesignerRow = [string, string | null]
interface DesignerPage {
  offset: number; rev: number; has_more: boolean; data: unknown[][]; field_id_list: string[]; record_id_list: string[]
  query_context: { record_scope: string; field_scope: string }
}
interface DesignerSnapshot {
  baseToken: string; tableId: string; viewId: string
  metadata: { table: { id: string }; fields: Array<{ id: string; name: string }> }
  viewFilter: { conditions: unknown[]; logic: string }
  pages: DesignerPage[]
}
interface DesignerSource { rows: DesignerRow[]; readRows: number; duplicates: number; revision: number }

export function operationsDesignerRow(values: unknown[]): DesignerRow {
  const id = values[0]
  if (values.length !== 2 || typeof id !== 'string' || !/^\d{1,128}$/.test(id) || /^0+$/.test(id)) throw new Error('商品ID必须是完整数字文本')
  const text = (value: unknown) => {
    if (value == null || value === '' || value === '\\N') return null
    if (typeof value !== 'string') throw new Error('设计师必须是姓名文本，不能使用人员ID或对象')
    return value.trim() || null
  }
  const value = values[1]
  const designer = Array.isArray(value) ? [...new Set(value.map(text).filter((item): item is string => item !== null))].join('、') || null : text(value)
  if (designer && [...designer].length > 255) throw new Error('设计师超过255个字符')
  return [id, designer]
}

export async function readOperationsDesignerSource(directory: string): Promise<DesignerSource> {
  const source = JSON.parse(await readFile(join(directory, 'source.json'), 'utf8')) as DesignerSnapshot
  if (source.baseToken !== 'ShtTbpEyyaqfGmsinKqcSAUanbh' || source.tableId !== 'tblkaJgUIVPt3YZW'
    || source.viewId !== 'vewk0ylJor' || source.metadata?.table?.id !== source.tableId
    || !Array.isArray(source.viewFilter?.conditions) || source.viewFilter.conditions.length !== 0
    || !Array.isArray(source.pages) || !source.pages.length) throw new Error('来源必须是用户指定的无筛选总表')
  const fields = ['商品ID', '设计师'].map(name => {
    const matches = source.metadata.fields.filter(field => field.name === name)
    if (matches.length !== 1) throw new Error('来源字段不能唯一定位：' + name)
    return matches[0]!.id
  })
  if (new Set(fields).size !== 2) throw new Error('来源字段ID重复')
  const rows = new Map<string, DesignerRow>(), recordIds = new Set<string>()
  let offset = 0, revision: number | undefined, duplicates = 0
  for (const [index, page] of source.pages.entries()) {
    if (page.offset !== offset || !Number.isSafeInteger(page.rev) || page.has_more !== (index < source.pages.length - 1)
      || page.query_context?.record_scope !== 'view_filtered_records' || page.query_context?.field_scope !== 'selected_fields'
      || !Array.isArray(page.data) || page.data.length !== page.record_id_list?.length || (!page.data.length && page.has_more)) throw new Error('来源分页不完整或范围错误')
    revision ??= page.rev
    if (revision !== page.rev) throw new Error('来源分页版本发生变化')
    const positions = fields.map(field => page.field_id_list.indexOf(field))
    if (positions.some(position => position < 0)) throw new Error('来源分页缺少字段')
    for (const [i, values] of page.data.entries()) {
      const recordId = page.record_id_list[i]!
      if (!recordId || recordIds.has(recordId) || values.length !== page.field_id_list.length) throw new Error('来源记录重复或字段不完整')
      recordIds.add(recordId)
      const row = operationsDesignerRow(positions.map(position => values[position]))
      const previous = rows.get(row[0])
      if (previous && previous[1] !== row[1]) throw new Error('同一商品ID对应不同设计师：' + row[0])
      if (previous) duplicates++
      rows.set(row[0], row)
    }
    offset += page.data.length
  }
  if (!rows.size) throw new Error('来源为空，未执行补齐')
  return { rows: [...rows.values()], readRows: offset, duplicates, revision: revision! }
}

export async function importOperationsDesigners(source: DesignerSource, apply = false, executor?: PoolConnection) {
  const rows = source.rows.map(operationsDesignerRow)
  if (!rows.length || new Set(rows.map(row => row[0])).size !== rows.length) throw new Error('来源为空或商品ID重复')
  const connection = executor ?? await database.getConnection()
  const lock = 'operations-product-import:' + createHash('sha256').update(config.database.name).digest('hex').slice(0, 32)
  let locked = false, transaction = false
  const eligible = "s.`设计师` IS NOT NULL AND (t.`设计师` IS NULL OR TRIM(t.`设计师`)='')"
  try {
    const [locks] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?,10) acquired', [lock])
    if (Number(locks[0]?.acquired) !== 1) throw new Error('已有运营商品信息导入正在进行')
    locked = true
    await connection.query('CREATE TEMPORARY TABLE operations_designer_stage (`商品ID` VARCHAR(128) COLLATE utf8mb4_0900_bin PRIMARY KEY, `设计师` VARCHAR(255) NULL) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    for (let offset = 0; offset < rows.length; offset += 200) await connection.query('INSERT INTO operations_designer_stage VALUES ?', [rows.slice(offset, offset + 200)])
    await connection.beginTransaction(); transaction = true
    const [before] = await connection.query<RowDataPacket[]>('SELECT `商品ID`,`设计师` FROM `运营商品信息` ORDER BY `商品ID` FOR UPDATE')
    const [matches] = await connection.query<RowDataPacket[]>(`SELECT COUNT(*) matched,COALESCE(SUM(${eligible}),0) fillable FROM \`运营商品信息\` t JOIN operations_designer_stage s ON t.\`商品ID\`=s.\`商品ID\``)
    const targetIds = new Set(before.map(row => row['商品ID']))
    const unmatchedIds = rows.filter(row => !targetIds.has(row[0])).map(row => row[0])
    const receipt = { applied: apply, sourceRows: source.readRows, uniqueSourceProducts: rows.length, sourceRevision: source.revision,
      duplicates: source.duplicates, sourceEmptyDesigners: rows.filter(row => row[1] === null).length,
      targetRows: before.length, matchedProducts: Number(matches[0]!.matched), updatedRows: Number(matches[0]!.fillable), unmatchedIds }
    if (!apply) { await connection.rollback(); transaction = false; return receipt }
    await connection.query(`UPDATE \`运营商品信息\` t JOIN operations_designer_stage s ON t.\`商品ID\`=s.\`商品ID\` SET t.\`设计师\`=s.\`设计师\` WHERE ${eligible}`)
    const [after] = await connection.query<RowDataPacket[]>('SELECT `商品ID`,`设计师` FROM `运营商品信息` ORDER BY `商品ID`')
    const sourceRows = new Map(rows)
    if (after.length !== before.length || after.some((row, index) => {
      const old = before[index]!
      const expected = old['设计师'] == null || !String(old['设计师']).trim() ? sourceRows.get(old['商品ID']) ?? old['设计师'] : old['设计师']
      return row['商品ID'] !== old['商品ID'] || row['设计师'] !== expected
    })) throw new Error('设计师补齐复核失败，已回滚')
    await connection.commit(); transaction = false
    if (receipt.updatedRows > 0) notifyTaobaoSourceChanged()
    return { ...receipt, mismatchRows: 0, filledTargetRows: after.filter(row => row['设计师'] != null && String(row['设计师']).trim()).length }
  } catch (error) { if (transaction) await connection.rollback(); throw error }
  finally {
    await connection.query('DROP TEMPORARY TABLE IF EXISTS operations_designer_stage').catch(() => {})
    if (locked) await connection.query('SELECT RELEASE_LOCK(?)', [lock]).catch(() => {})
    if (!executor) connection.release()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const index = process.argv.indexOf('--source')
    if (index < 0 || !process.argv[index + 1]) throw new Error('请通过--source指定完整来源快照目录')
    const directory = resolve(process.argv[index + 1]!)
    const source = await readOperationsDesignerSource(directory)
    if (process.argv.includes('--apply')) await redisClient.connect()
    const receipt = await importOperationsDesigners(source, process.argv.includes('--apply'))
    await writeFile(join(directory, receipt.applied ? 'receipt.json' : 'preview.json'), JSON.stringify(receipt, null, 2))
    console.log(JSON.stringify(receipt, null, 2))
  } catch (error) { console.error((error as Error).message); process.exitCode = 1 }
  finally {
    await flushTaobaoSourceNotifications()
    if (redisClient.isOpen) await redisClient.quit()
    await database.end()
  }
}
