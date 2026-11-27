import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, open, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { RowDataPacket } from 'mysql2/promise'
import { config } from './config.js'
import { database } from './db.js'

const execute = promisify(execFile)
const tableId = 'tblkaJgUIVPt3YZW'
const viewId = 'vewU7IErfj'
const fields = [
  { id: 'fld5grCO1I', name: '商品ID' },
  { id: 'fld0tGQBJn', name: '合作级别' },
  { id: 'fldFsh3C5f', name: '近15d合作量' },
  { id: 'flduKhCPjk', name: '近15d发文' },
  { id: 'fldljPKtqb', name: '近15d爆文数' },
]
const columns = ['商品ID', '合作级别', '近15天合作量', '近15天发文', '近15天爆文数']
const quote = (name: string) => '`' + name + '`'
type SourceRow = Array<string | null>
interface SourcePage {
  data: unknown[][]
  field_id_list: string[]
  record_id_list: string[]
  has_more: boolean
  rev: number
}

async function base<T>(args: string[]): Promise<T> {
  const argv = ['base', ...args, '--as', 'user', '--format', 'json']
  const binary = process.env.LARK_CLI_PATH?.trim() || 'lark-cli'
  const options = { windowsHide: true, timeout: 60_000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' } }
  const command = '& ' + [binary, ...argv].map((value) => "'" + value.replace(/'/g, "''") + "'").join(' ') + '; exit $LASTEXITCODE'
  const { stdout } = process.platform === 'win32'
    ? await execute(process.env.POWERSHELL_PATH?.trim() || 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], options)
    : await execute(binary, argv, options)
  const result = JSON.parse(stdout) as { ok: boolean, data: T }
  if (!result.ok) throw new Error('飞书读取失败。')
  return result.data
}

export function cooperationRow(values: unknown[]): SourceRow {
  if (values.length !== 5) throw new Error('飞书字段数量不符。')
  const id = String(values[0] ?? '').trim()
  if (!/^\d{1,128}$/.test(id) || (typeof values[0] === 'number' && !Number.isSafeInteger(values[0]))) throw new Error('商品ID不是完整数字文本。')
  if (values[1] != null && typeof values[1] !== 'string') throw new Error('合作级别返回了不支持的值类型。')
  return [id, String(values[1] ?? '').trim() || null, ...values.slice(2).map((value, index) => {
    if (value == null || value === '') return null
    if (typeof value !== 'number' && typeof value !== 'string') throw new Error(fields[index + 2]!.name + '不是数字。')
    if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error(fields[index + 2]!.name + '不是安全整数。')
    const number = String(value).trim()
    if (!/^\d+(?:\.0+)?$/.test(number)) throw new Error(fields[index + 2]!.name + '必须为非负整数。')
    const integer = BigInt(number.split('.')[0]!)
    if (integer > 18446744073709551615n) throw new Error(fields[index + 2]!.name + '超出整数范围。')
    return integer.toString()
  })]
}

async function readSource(token: string) {
  const metadata = await base<{ fields: Array<{ id: string, name: string, type: string }> }>(['+table-get', '--base-token', token, '--table-id', tableId])
  for (const field of fields) {
    if (!metadata.fields.some((actual) => actual.id === field.id && actual.name === field.name)) throw new Error('飞书字段映射已变化：' + field.name)
  }
  const records = new Map<string, SourceRow>()
  const seenRecordIds = new Set<string>()
  let offset = 0, revision: number | undefined, duplicates = 0
  for (;;) {
    const page = await base<SourcePage>(['+record-list', '--base-token', token, '--table-id', tableId, '--view-id', viewId,
      '--offset', String(offset), '--limit', '200', ...fields.flatMap((field) => ['--field-id', field.id])])
    if (revision === undefined) revision = page.rev
    if (revision !== page.rev) throw new Error('飞书表在读取期间发生变化，请重新执行同步。')
    if (page.record_id_list.length !== page.data.length || (!page.data.length && page.has_more)) throw new Error('飞书分页返回不完整。')
    const positions = fields.map((field) => page.field_id_list.indexOf(field.id))
    if (positions.some((index) => index < 0)) throw new Error('飞书分页缺少所需字段。')
    page.data.forEach((row, index) => {
      const recordId = page.record_id_list[index]!
      if (seenRecordIds.has(recordId)) throw new Error('飞书分页重复返回记录，请重新执行。')
      seenRecordIds.add(recordId)
      let parsed: SourceRow
      try { parsed = cooperationRow(positions.map((position) => row[position])) } catch (error) { throw new Error(recordId + '：' + (error as Error).message) }
      const previous = records.get(parsed[0]!)
      if (previous && JSON.stringify(previous) !== JSON.stringify(parsed)) throw new Error('同一商品ID存在不同合作数据：' + parsed[0])
      if (previous) duplicates++
      records.set(parsed[0]!, parsed)
    })
    offset += page.data.length
    console.log(JSON.stringify({ phase: 'source', readRows: offset, hasMore: page.has_more }))
    if (!page.has_more) break
  }
  if (!records.size) throw new Error('飞书运营表为空，未执行同步。')
  return { rows: [...records.values()], revision, readRows: offset, duplicates }
}

async function main() {
  const token = process.env.LARK_BASE_TOKEN?.trim()
  if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error('请在根目录.env配置有效的LARK_BASE_TOKEN。')
  const source = await readSource(token)
  const apply = process.argv.includes('--apply')
  const connection = await database.getConnection()
  const directory = join(config.uploadDirectory, '.operations-cooperation-sync', randomUUID())
  let backup: Awaited<ReturnType<typeof open>> | undefined
  try {
    const [db] = await connection.query<RowDataPacket[]>('SELECT DATABASE() name')
    if (db[0]?.name !== 'operations center') throw new Error('目标数据库与本次授权不符。')
    await connection.query('CREATE TEMPORARY TABLE cooperation_sync (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY, `合作级别` LONGTEXT NULL, `近15天合作量` BIGINT UNSIGNED NULL, `近15天发文` BIGINT UNSIGNED NULL, `近15天爆文数` BIGINT UNSIGNED NULL) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    for (let start = 0; start < source.rows.length; start += 200) await connection.query('INSERT INTO cooperation_sync VALUES ?', [source.rows.slice(start, start + 200)])
    const different = columns.slice(1).map((column) => `NOT (o.${quote(column)} <=> s.${quote(column)})`).join(' OR ')
    const [matches] = await connection.query<RowDataPacket[]>(`SELECT COUNT(*) matched_rows,COUNT(DISTINCT o.\`商品ID\`) matched_products,COALESCE(SUM(${different}),0) changed_rows FROM \`运营主表\` o JOIN cooperation_sync s ON s.\`商品ID\`=o.\`商品ID\``)
    const [missing] = await connection.query<RowDataPacket[]>('SELECT s.`商品ID` id FROM cooperation_sync s LEFT JOIN `运营主表` o ON o.`商品ID`=s.`商品ID` WHERE o.`商品ID` IS NULL')
    const [before] = await connection.query<RowDataPacket[]>('SELECT COUNT(*) total FROM `运营主表`')
    const counts = { sourceRows: source.readRows, sourceProductIds: source.rows.length, sameValueDuplicates: source.duplicates,
      matchedProductIds: Number(matches[0]!.matched_products), matchedRows: Number(matches[0]!.matched_rows),
      changedRows: Number(matches[0]!.changed_rows), unmatchedProductIds: missing.length, totalRows: Number(before[0]!.total) }
    console.log(JSON.stringify({ phase: 'preview', ...counts }))
    if (!apply || counts.changedRows === 0) return
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(join(directory, 'source.json'), JSON.stringify({ tableId, viewId, revision: source.revision, counts, rows: source.rows, unmatchedIds: missing.map((row) => row.id) }), { flag: 'wx', mode: 0o600 })
    backup = await open(join(directory, 'before.ndjson'), 'wx', 0o600)
    await connection.beginTransaction()
    const [active] = await connection.query<RowDataPacket[]>('SELECT id FROM upload_imports WHERE kind=? AND status IN (?,?,?,?) FOR UPDATE', ['operations', 'uploading', 'receiving', 'processing', 'stopping'])
    if (active.length) throw new Error('运营主表正在上传，请完成后再同步。')
    let cursor: [string, string] | undefined, backedUp = 0
    for (;;) {
      const projection = columns.map((column) => 'o.' + quote(column)).join(',')
      const [rows] = await connection.query<RowDataPacket[]>(`SELECT ${projection},CAST(o.\`统计日期\` AS CHAR) statistics_date,DATE_FORMAT(o.\`更新时间\`,'%Y-%m-%d %H:%i:%s.%f') updated_at FROM \`运营主表\` o JOIN cooperation_sync s ON s.\`商品ID\`=o.\`商品ID\` WHERE (${different})${cursor ? ' AND (o.`商品ID`,o.`统计日期`)>(?,?)' : ''} ORDER BY o.\`商品ID\`,o.\`统计日期\` LIMIT 1000 FOR UPDATE`, cursor ?? [])
      if (!rows.length) break
      await backup.write(rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
      backedUp += rows.length
      cursor = [String(rows.at(-1)!['商品ID']), String(rows.at(-1)!.statistics_date)]
    }
    await backup.sync()
    await backup.close(); backup = undefined
    if (backedUp !== counts.changedRows) throw new Error('运营主表在预览后发生变化，已取消。')
    const assignments = columns.slice(1).map((column) => `o.${quote(column)}=s.${quote(column)}`).join(',')
    const [updated] = await connection.query<import('mysql2').ResultSetHeader>(`UPDATE \`运营主表\` o JOIN cooperation_sync s ON s.\`商品ID\`=o.\`商品ID\` SET ${assignments} WHERE ${different}`)
    if (updated.affectedRows !== backedUp) throw new Error('写入行数与备份不一致，已回滚。')
    const [mismatch] = await connection.query<RowDataPacket[]>(`SELECT COUNT(*) total FROM \`运营主表\` o JOIN cooperation_sync s ON s.\`商品ID\`=o.\`商品ID\` WHERE ${different}`)
    const [after] = await connection.query<RowDataPacket[]>('SELECT COUNT(*) total FROM `运营主表`')
    if (Number(mismatch[0]!.total) !== 0 || Number(after[0]!.total) !== counts.totalRows) throw new Error('同步复核失败，已回滚。')
    await connection.commit()
    console.log(JSON.stringify({ phase: 'committed', ...counts, backupDirectory: directory, mismatchRows: 0 }))
  } catch (error) { await connection.rollback(); throw error } finally { await backup?.close(); connection.release() }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main() } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 } finally { await database.end() }
}
