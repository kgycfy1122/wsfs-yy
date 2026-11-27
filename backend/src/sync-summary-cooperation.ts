import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise'
import { config } from './config.js'
import { database } from './db.js'

const sourceUrl = 'https://dcnfswuaj7ld.feishu.cn/wiki/JdCawa4Dui7oD7kB372cGrpHnde?table=tblkaJgUIVPt3YZW&view=vewU7IErfj'
const tableId = 'tblkaJgUIVPt3YZW', viewId = 'vewU7IErfj'
const fields = [{ id: 'fld5grCO1I', name: '商品ID' }, { id: 'fld0tGQBJn', name: '合作级别' }]
const execute = promisify(execFile)
export type CooperationRecord = [string, string | null]

async function base<T>(args: string[]): Promise<T> {
  const argv = ['base', ...args, '--as', 'user', '--format', 'json']
  const options = { windowsHide: true, timeout: 60_000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' } }
  const command = '& ' + ['lark-cli', ...argv].map((value) => "'" + value.replace(/'/g, "''") + "'").join(' ') + '; exit $LASTEXITCODE'
  const { stdout } = process.platform === 'win32'
    ? await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], options)
    : await execute('lark-cli', argv, options)
  const result = JSON.parse(stdout) as { ok: boolean, data: T }
  if (!result.ok) throw new Error('飞书读取失败，未写入数据库。')
  return result.data
}

export function cooperationRecord(values: unknown[]): CooperationRecord {
  if (values.length !== 2) throw new Error('合作字段数量不符。')
  const id = typeof values[0] === 'string' ? values[0].trim() : ''
  if (!/^\d{1,128}$/.test(id)) throw new Error('商品ID必须为完整数字文本。')
  const selected = values[1]
  if (Array.isArray(selected) && (selected.length > 1 || selected.some((value) => typeof value !== 'string'))) throw new Error('合作级别应只有一个选项。')
  const value = Array.isArray(selected) ? selected[0] : selected
  if (value !== null && value !== undefined && typeof value !== 'string') throw new Error('合作级别不是文本。')
  const level = typeof value === 'string' ? value.trim() : ''
  if (Array.from(level).length > 80 || /[\u0000-\u001f\u007f]/.test(level)) throw new Error('合作级别文本无效。')
  return [id, level || null]
}

export function uniqueCooperationRecords(rows: CooperationRecord[]) {
  const byId = new Map<string, string | null>()
  for (const [id, level] of rows) {
    if (byId.has(id) && byId.get(id) !== level) throw new Error('同一商品ID存在不同合作级别，未同步：' + id)
    byId.set(id, level)
  }
  return [...byId] as CooperationRecord[]
}

async function readSource() {
  const resolved = await base<{ base_token: string }>(['+url-resolve', '--url', sourceUrl])
  const token = resolved.base_token
  const metadata = await base<{ fields: Array<{ id: string, name: string }> }>(['+table-get', '--base-token', token, '--table-id', tableId])
  for (const field of fields) if (!metadata.fields.some((actual) => actual.id === field.id && actual.name === field.name)) throw new Error('飞书字段映射变化：' + field.name)
  const rows: CooperationRecord[] = [], seen = new Set<string>()
  let offset = 0, revision: number | undefined
  for (;;) {
    const page = await base<{ data: unknown[][], field_id_list: string[], record_id_list: string[], has_more: boolean, rev: number }>(
      ['+record-list', '--base-token', token, '--table-id', tableId, '--view-id', viewId, '--offset', String(offset), '--limit', '200', ...fields.flatMap((field) => ['--field-id', field.id])])
    revision ??= page.rev
    if (revision !== page.rev) throw new Error('飞书数据读取期间发生变化，请重新同步。')
    if (page.data.length !== page.record_id_list.length || (!page.data.length && page.has_more)) throw new Error('飞书分页不完整。')
    const positions = fields.map((field) => page.field_id_list.indexOf(field.id))
    if (positions.some((position) => position < 0)) throw new Error('飞书返回缺少所需字段。')
    page.data.forEach((row, index) => {
      const recordId = page.record_id_list[index]!
      if (seen.has(recordId)) throw new Error('飞书分页记录重复。')
      seen.add(recordId)
      rows.push(cooperationRecord(positions.map((position) => row[position])))
    })
    offset += page.data.length
    console.log(JSON.stringify({ phase: 'source', readRows: offset, hasMore: page.has_more }))
    if (!page.has_more) break
  }
  if (!rows.length) throw new Error('飞书视图为空，未执行同步。')
  return { sourceUrl, tableId, viewId, revision, readRows: rows.length, rows: uniqueCooperationRecords(rows) }
}

export async function syncSummaryCooperation(connection: PoolConnection, rawRows: CooperationRecord[], apply = false,
  beforeWrite?: (rows: RowDataPacket[]) => Promise<void>) {
  const rows = uniqueCooperationRecords(rawRows.map(cooperationRecord))
  await connection.query('DROP TEMPORARY TABLE IF EXISTS summary_cooperation_sync')
  await connection.query('CREATE TEMPORARY TABLE summary_cooperation_sync (id VARCHAR(128) NOT NULL PRIMARY KEY, level VARCHAR(80) NULL) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
  try {
    for (let offset = 0; offset < rows.length; offset += 200) await connection.query('INSERT INTO summary_cooperation_sync VALUES ?', [rows.slice(offset, offset + 200)])
    await connection.beginTransaction()
    const [matched] = await connection.query<RowDataPacket[]>('SELECT s.`商品ID` id, s.`合作等级` previous, v.level FROM `运营汇总表` s JOIN summary_cooperation_sync v ON v.id=s.`商品ID` ORDER BY s.`商品ID` FOR UPDATE')
    const changed = matched.filter((row) => row.previous !== row.level)
    const [missing] = await connection.query<RowDataPacket[]>('SELECT v.id FROM summary_cooperation_sync v LEFT JOIN `运营汇总表` s ON s.`商品ID`=v.id WHERE s.`商品ID` IS NULL ORDER BY v.id')
    const counts = { sourceProducts: rows.length, matchedProducts: matched.length, changedProducts: changed.length,
      matchedWithLevel: matched.filter((row) => row.level !== null).length, unmatchedProducts: missing.length }
    if (!apply) { await connection.rollback(); return { ...counts, unmatchedIds: missing.map((row) => row.id) } }
    await beforeWrite?.(changed)
    const [updated] = await connection.query<ResultSetHeader>('UPDATE `运营汇总表` s JOIN summary_cooperation_sync v ON v.id=s.`商品ID` SET s.`合作等级`=v.level WHERE NOT(s.`合作等级` <=> v.level)')
    if (updated.affectedRows !== changed.length) throw new Error('写入数量不符，已取消同步。')
    const [mismatch] = await connection.query<RowDataPacket[]>('SELECT COUNT(*) total FROM `运营汇总表` s JOIN summary_cooperation_sync v ON v.id=s.`商品ID` WHERE NOT(s.`合作等级` <=> v.level)')
    if (Number(mismatch[0]!.total)) throw new Error('同步对账不符，已回滚。')
    await connection.commit()
    return { ...counts, unmatchedIds: missing.map((row) => row.id) }
  } catch (error) { await connection.rollback(); throw error } finally { await connection.query('DROP TEMPORARY TABLE IF EXISTS summary_cooperation_sync') }
}

async function main() {
  const source = await readSource(), apply = process.argv.includes('--apply')
  const connection = await database.getConnection()
  const directory = join(config.uploadDirectory, '.summary-cooperation-sync', randomUUID())
  try {
    const result = await syncSummaryCooperation(connection, source.rows, apply, async (before) => {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await writeFile(join(directory, 'source.json'), JSON.stringify(source), { flag: 'wx', mode: 0o600 })
      await writeFile(join(directory, 'before.json'), JSON.stringify(before), { flag: 'wx', mode: 0o600 })
    })
    console.log(JSON.stringify({ phase: apply ? 'committed' : 'preview', ...result, ...(apply ? { backupDirectory: directory } : {}) }))
  } finally { connection.release() }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main() } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 } finally { await database.end() }
}
