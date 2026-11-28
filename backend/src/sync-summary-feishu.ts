import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { RowDataPacket } from 'mysql2/promise'
import { config } from './config.js'
import { database } from './db.js'
import { bagOf, crowdBagLabel } from './taobao-diagnosis-rules.js'

const execute = promisify(execFile)
const tableId = 'tblkaJgUIVPt3YZW', viewId = 'vewU7IErfj'
export const summaryFieldMappings = [
  ['商品ID', '商品ID'], ['关键词计划', '关键词计划'], ['人群计划', '人群计划'],
  ['关键词调整', '关键词调整'], ['关键词钱袋调整', '关键词钱袋调整'], ['关键词诊断', '关键词诊断'],
  ['人群调整', '人群调整'], ['人群钱袋调整', '人群钱袋调整'], ['人群诊断', '人群诊断'],
  ['关键词诊断日期', '关键词诊断日'], ['人群诊断日期', '人群诊断日'],
] as const
const columns = summaryFieldMappings.map(([, target]) => target)
const quote = (name: string) => '`' + name + '`'
type SourceRow = Array<string | null>
interface SourcePage { data: unknown[][], field_id_list: string[], record_id_list: string[], has_more: boolean, rev: number }
interface ExportedSource { tableId: string, viewId: string, revision: number, readRows: number, duplicates: number, rows: SourceRow[] }

async function base<T>(args: string[]): Promise<T> {
  const binary = process.env.LARK_CLI_PATH?.trim() || 'lark-cli'
  const argv = ['base', ...args, '--as', 'user', '--format', 'json']
  const options = { windowsHide: true, timeout: 60_000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' } }
  const command = '& ' + [binary, ...argv].map(value => "'" + value.replace(/'/g, "''") + "'").join(' ') + '; exit $LASTEXITCODE'
  const { stdout } = process.platform === 'win32'
    ? await execute(process.env.POWERSHELL_PATH?.trim() || 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], options)
    : await execute(binary, argv, options)
  const envelope = JSON.parse(stdout) as { ok: boolean, data: T }
  if (!envelope.ok) throw new Error('飞书读取失败。')
  return envelope.data
}

export function summarySourceRow(values: unknown[]): SourceRow {
  if (values.length !== columns.length) throw new Error('来源字段数量不符。')
  const id = String(values[0] ?? '').trim()
  if (!/^\d{1,128}$/.test(id) || /^0+$/.test(id) || (typeof values[0] === 'number' && !Number.isSafeInteger(values[0]))) throw new Error('商品ID不是完整数字文本。')
  return [id, ...values.slice(1).map((value, index) => {
    if (value === null || value === undefined || value === '') return null
    const name = columns[index + 1]!
    if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value))) throw new Error(name + '返回了不支持的值类型。')
    const text = String(value)
    if (name.endsWith('诊断日')) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error(name + '不是单一的YYYY-MM-DD日期。')
      const date = new Date(text + 'T00:00:00Z')
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== text) throw new Error(name + '不是有效日期。')
    }
    return text
  })]
}

export async function readSummarySource(token: string): Promise<ExportedSource> {
  const metadata = await base<{ fields: Array<{ id: string, name: string }> }>(['+table-get', '--base-token', token, '--table-id', tableId])
  const fields = summaryFieldMappings.map(([name]) => {
    const matches = metadata.fields.filter(field => field.name === name)
    if (matches.length !== 1) throw new Error('来源字段无法唯一定位：' + name)
    return matches[0]!
  })
  const records = new Map<string, SourceRow>(), recordIds = new Set<string>()
  let offset = 0, revision: number | undefined, duplicates = 0
  for (;;) {
    const page = await base<SourcePage>(['+record-list', '--base-token', token, '--table-id', tableId, '--view-id', viewId,
      '--offset', String(offset), '--limit', '200', ...fields.flatMap(field => ['--field-id', field.id])])
    if (!Number.isSafeInteger(page.rev)) throw new Error('来源未返回有效版本号。')
    revision ??= page.rev
    if (revision !== page.rev) throw new Error('来源在分页期间发生变化，已停止，尚未写入数据库。')
    if (page.record_id_list.length !== page.data.length || (!page.data.length && page.has_more)) throw new Error('来源分页不完整。')
    const positions = fields.map(field => page.field_id_list.indexOf(field.id))
    if (positions.some(position => position < 0)) throw new Error('来源分页缺少所需字段。')
    for (let index = 0; index < page.data.length; index++) {
      const recordId = page.record_id_list[index]!
      if (!recordId || recordIds.has(recordId)) throw new Error('来源分页重复或缺少记录ID。')
      recordIds.add(recordId)
      let row: SourceRow
      try { row = summarySourceRow(positions.map(position => page.data[index]![position])) } catch (error) { throw new Error(recordId + '：' + (error as Error).message) }
      const previous = records.get(row[0]!)
      if (previous && JSON.stringify(previous) !== JSON.stringify(row)) throw new Error('同一商品ID存在不同数据：' + row[0])
      if (previous) duplicates++
      records.set(row[0]!, row)
    }
    offset += page.data.length
    console.log(JSON.stringify({ phase: 'source', readRows: offset, hasMore: page.has_more }))
    if (!page.has_more) break
  }
  if (!records.size) throw new Error('来源为空，未执行导入。')
  return { tableId, viewId, revision: revision!, readRows: offset, duplicates, rows: [...records.values()] }
}

export async function importSummarySource(source: ExportedSource, directory: string, apply: boolean) {
  if (source.tableId !== tableId || source.viewId !== viewId) throw new Error('来源表或视图与本次授权不符。')
  const rows = source.rows.map(summarySourceRow)
  if (!rows.length || new Set(rows.map(row => row[0])).size !== rows.length) throw new Error('来源为空或有重复商品ID。')
  const connection = await database.getConnection()
  const different = columns.slice(1).map(column => `NOT (CAST(o.${quote(column)} AS BINARY) <=> CAST(s.${quote(column)} AS BINARY))`).join(' OR ')
  try {
    await connection.query('CREATE TEMPORARY TABLE summary_feishu_sync (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY, '
      + columns.slice(1).map(column => `${quote(column)} ${column.endsWith('诊断日') ? 'DATE' : 'LONGTEXT'} NULL`).join(', ')
      + ') CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    for (let offset = 0; offset < rows.length; offset += 200) await connection.query('INSERT INTO summary_feishu_sync VALUES ?', [rows.slice(offset, offset + 200)])
    await connection.beginTransaction()
    const [before] = await connection.query<RowDataPacket[]>('SELECT *, CAST(`关键词诊断日` AS CHAR) AS `关键词诊断日`, CAST(`人群诊断日` AS CHAR) AS `人群诊断日` FROM `运营汇总表` ORDER BY `商品ID` FOR UPDATE')
    const [matches] = await connection.query<RowDataPacket[]>(`SELECT COUNT(*) matched, COALESCE(SUM(${different}),0) changed FROM \`运营汇总表\` o JOIN summary_feishu_sync s ON s.\`商品ID\`=o.\`商品ID\``)
    const [unmatched] = await connection.query<RowDataPacket[]>('SELECT s.`商品ID` id FROM summary_feishu_sync s LEFT JOIN `运营汇总表` o ON o.`商品ID`=s.`商品ID` WHERE o.`商品ID` IS NULL ORDER BY s.`商品ID`')
    const counts = { sourceRows: source.readRows, sourceProductIds: rows.length, matchedProductIds: Number(matches[0]!.matched),
      changedProductIds: Number(matches[0]!.changed), unmatchedProductIds: unmatched.length, targetRows: before.length }
    console.log(JSON.stringify({ phase: 'preview', ...counts }))
    if (!apply) { await connection.rollback(); return counts }
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(join(directory, 'before.json'), JSON.stringify(before), { flag: 'wx', mode: 0o600 })
    const assignments = columns.slice(1).map(column => `o.${quote(column)}=s.${quote(column)}`).join(', ')
    await connection.query(`UPDATE \`运营汇总表\` o JOIN summary_feishu_sync s ON s.\`商品ID\`=o.\`商品ID\` SET ${assignments} WHERE ${different}`)
    const [mismatch] = await connection.query<RowDataPacket[]>(`SELECT COUNT(*) total FROM \`运营汇总表\` o JOIN summary_feishu_sync s ON s.\`商品ID\`=o.\`商品ID\` WHERE ${different}`)
    const [after] = await connection.query<RowDataPacket[]>('SELECT *, CAST(`关键词诊断日` AS CHAR) AS `关键词诊断日`, CAST(`人群诊断日` AS CHAR) AS `人群诊断日` FROM `运营汇总表` ORDER BY `商品ID`')
    const unrelated = (records: RowDataPacket[]) => JSON.stringify(records.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => key !== '人群钱袋' && !columns.slice(1).includes(key as typeof columns[number])))))
    if (Number(mismatch[0]!.total) !== 0 || after.length !== before.length || unrelated(after) !== unrelated(before)) throw new Error('导入复核失败，已回滚。')
    const byId = new Map(rows.map(row => [row[0], row]))
    for (let index = 0; index < after.length; index++) {
      if (!byId.has(String(after[index]!['商品ID'])) && JSON.stringify(after[index]) !== JSON.stringify(before[index])) throw new Error('未匹配商品发生变化，已回滚。')
      const changed = after[index]!['人群计划'] !== before[index]!['人群计划']
      const expected = changed ? crowdBagLabel(bagOf([after[index]!['人群计划'] ?? ''])) : before[index]!['人群钱袋']
      if (after[index]!['人群钱袋'] !== expected) throw new Error('人群钱袋归类复核失败，已回滚。')
    }
    await writeFile(join(directory, 'receipt.json'), JSON.stringify({ status: 'verified-before-commit', ...counts, unmatchedIds: unmatched.map(row => row.id), fields: columns.slice(1) }), { flag: 'wx', mode: 0o600 })
    await connection.commit()
    console.log(JSON.stringify({ phase: 'committed', ...counts, mismatchRows: 0, backupDirectory: directory }))
    return counts
  } catch (error) { await connection.rollback(); throw error } finally {
    await connection.query('DROP TEMPORARY TABLE IF EXISTS summary_feishu_sync').catch(() => {})
    connection.release()
  }
}

async function main() {
  if (config.database.name !== 'operations center') throw new Error('目标数据库与本次授权不符。')
  const args = process.argv.slice(2), sourceIndex = args.indexOf('--source')
  let source: ExportedSource, directory: string
  if (sourceIndex >= 0) {
    if (!args[sourceIndex + 1]) throw new Error('缺少来源快照路径。')
    const sourcePath = resolve(args[sourceIndex + 1]!)
    source = JSON.parse(await readFile(sourcePath, 'utf8')) as ExportedSource
    directory = join(config.uploadDirectory, '.summary-feishu-import', randomUUID())
  } else {
    const token = process.env.LARK_BASE_TOKEN?.trim()
    if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error('根目录.env缺少有效的LARK_BASE_TOKEN。')
    source = await readSummarySource(token)
    directory = join(config.uploadDirectory, '.summary-feishu-import', randomUUID())
  }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await writeFile(join(directory, 'source.json'), JSON.stringify(source), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ phase: 'snapshot', sourcePath: join(directory, 'source.json'), revision: source.revision }))
  await importSummarySource(source, directory, args.includes('--apply'))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main() } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 } finally { await database.end() }
}
