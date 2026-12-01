import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { config } from './config.js'
import { database } from './db.js'
import { categoryOrder, createPlan, getPlan, parsePlan, validDate, type PlanInput } from './enterprise-planning.js'

const tableId = 'tbldCVB9T9Ag4Ez0', viewId = 'vew81Ty4yo'
export const planningSourceFields = ['预热时间', '上新时间', '上新总量', '核心季节', '营销重点', '备注',
  ...categoryOrder, '趋势&需求（上装）', '趋势&需求（下装）', '趋势&需求（外套）', '趋势备注']
interface SourcePage {
  offset: number; data: unknown[][]; field_id_list: string[]; record_id_list: string[]
  has_more: boolean; rev: number; timezone: string
  query_context: { field_scope: string; record_scope: string }
}
interface Snapshot {
  sourceUrl: string; baseToken: string; tableId: string; viewId: string
  metadata: { table: { id: string }; fields: { id: string; name: string; type: string }[] }
  pages: SourcePage[]
}
interface PlanningSource {
  rows: { recordId: string; input: PlanInput }[]
  emptyRecordIds: string[]; revision: number; readRows: number
  attachments: { filename: string; name: string; data: Buffer }[]
}

function sourceDate(value: unknown, formula = false): string | null {
  if (value === null || value === undefined || value === '') return null
  let date: string
  if (formula && (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)))) {
    const serial = Number(value)
    if (!Number.isInteger(serial) || serial < 61 || serial > 2958465) throw new Error('预热日期序列值无效。')
    date = new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10)
  } else if (typeof value === 'string' && validDate(value)) date = value
  else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value))) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(value))
    const part = (type: string) => parts.find(item => item.type === type)?.value
    date = `${part('year')}-${part('month')}-${part('day')}`
  } else throw new Error('来源日期格式不支持。')
  if (!validDate(date)) throw new Error('来源日期无效。')
  return date
}
function defaultWarmup(launchDate: string | null) {
  if (!launchDate) return null
  const date = new Date(launchDate + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() - 7)
  return date.toISOString().slice(0, 10)
}
export function planningImportKey(input: PlanInput) {
  return JSON.stringify([input.warmupOverride || defaultWarmup(input.launchDate), input.launchDate, input.launchTotal,
    [...input.seasons].sort(), input.marketingFocus, input.notes, categoryOrder.map(name => input.categoryPlans[name] || ''),
    input.trendDemands.tops, input.trendDemands.bottoms, input.trendDemands.outerwear, input.trendNotes])
}

export async function readPlanningSource(directory: string): Promise<PlanningSource> {
  const source = JSON.parse(await readFile(join(directory, 'source.json'), 'utf8')) as Snapshot
  if (source.tableId !== tableId || source.viewId !== viewId || source.metadata?.table?.id !== tableId
    || source.baseToken !== 'ShtTbpEyyaqfGmsinKqcSAUanbh' || !Array.isArray(source.pages) || !source.pages.length) throw new Error('来源不是本次指定的飞书表和视图。')
  const fieldIds = planningSourceFields.map(name => {
    const matches = source.metadata.fields.filter(field => field.name === name)
    if (matches.length !== 1) throw new Error('来源字段无法唯一匹配：' + name)
    return matches[0]!.id
  })
  if (new Set(fieldIds).size !== fieldIds.length) throw new Error('来源字段ID重复。')
  const seen = new Set<string>(), attachments = new Map<string, PlanningSource['attachments'][number]>()
  const rows: PlanningSource['rows'] = [], emptyRecordIds: string[] = []
  let offset = 0, revision: number | undefined
  for (const [pageIndex, page] of source.pages.entries()) {
    if (!Number.isSafeInteger(page.rev) || page.offset !== offset || page.timezone !== 'Asia/Shanghai'
      || page.query_context?.record_scope !== 'view_filtered_records'
      || page.has_more !== (pageIndex < source.pages.length - 1)
      || !Array.isArray(page.data) || page.data.length !== page.record_id_list.length || (!page.data.length && page.has_more)) throw new Error('来源分页不完整或读取范围不符。')
    revision ??= page.rev
    if (revision !== page.rev) throw new Error('来源分页版本不一致，未导入。')
    const positions = fieldIds.map(id => page.field_id_list.indexOf(id))
    if (positions.some(position => position < 0)) throw new Error('来源分页缺少字段。')
    for (const [rowIndex, row] of page.data.entries()) {
      const recordId = page.record_id_list[rowIndex]!
      if (!recordId || seen.has(recordId) || row.length !== page.field_id_list.length) throw new Error('来源记录重复或不完整。')
      seen.add(recordId)
      const cell = (name: string) => row[positions[planningSourceFields.indexOf(name)]!]
      const text = (name: string) => {
        const value = cell(name)
        if (value === null || value === undefined) return ''
        if (typeof value !== 'string') throw new Error(recordId + '：' + name + '不是文本。')
        return value.trim()
      }
      const launchDate = sourceDate(cell('上新时间')), warmupDate = sourceDate(cell('预热时间'), true)
      const rawTotal = cell('上新总量')
      if (rawTotal !== null && rawTotal !== '' && typeof rawTotal !== 'number' && (typeof rawTotal !== 'string' || !/^\d+$/.test(rawTotal))) throw new Error(recordId + '：上新总量不是整数。')
      const trendDemands = { tops: '', bottoms: '', outerwear: '' }
      for (const [index, key] of (['tops', 'bottoms', 'outerwear'] as const).entries()) {
        const files = cell(['趋势&需求（上装）', '趋势&需求（下装）', '趋势&需求（外套）'][index]!)
        if (files === null || files === undefined) continue
        if (!Array.isArray(files)) throw new Error(recordId + '：趋势附件格式无效。')
        const links: string[] = []
        for (const file of files as { file_token: string; name: string; size: number }[]) {
          if (!/^[a-zA-Z0-9]+$/.test(file.file_token) || typeof file.name !== 'string' || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > config.uploadMaxBytes) throw new Error('来源附件信息无效。')
          const data = await readFile(join(directory, 'attachments', file.file_token + '.png'))
          if (data.length !== file.size || !data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('附件缺失、大小不符或不是PNG原图。')
          const filename = createHash('sha256').update(data).digest('hex') + '.png'
          attachments.set(filename, { filename, name: file.name, data })
          const name = file.name.replace(/[\[\]\r\n]/g, ' ').trim().slice(0, 200) || '趋势图片'
          links.push(`[${name}](/api/enterprise-planning/attachments/${filename})`)
        }
        trendDemands[key] = links.join('\n')
      }
      if (launchDate && !warmupDate) throw new Error(recordId + '：有上新时间但缺少预热计算结果。')
      const input = parsePlan({ launchDate, warmupOverride: warmupDate === defaultWarmup(launchDate) ? null : warmupDate,
        launchTotal: rawTotal === null || rawTotal === undefined || rawTotal === '' ? null : Number(rawTotal),
        seasons: cell('核心季节') ?? [], marketingFocus: text('营销重点'), notes: text('备注'),
        categoryPlans: Object.fromEntries(categoryOrder.map(name => [name, text(name)])), trendDemands, trendNotes: text('趋势备注') })
      const empty = !input.launchDate && !input.warmupOverride && !input.launchTotal && !input.seasons.length && !input.marketingFocus
        && !input.notes && !Object.keys(input.categoryPlans).length && !input.trendNotes && !Object.values(trendDemands).some(Boolean)
      if (empty) emptyRecordIds.push(recordId)
      else rows.push({ recordId, input })
    }
    offset += page.data.length
  }
  if (!rows.length) throw new Error('来源没有有效记录，未导入。')
  return { rows, emptyRecordIds, revision: revision!, readRows: offset, attachments: [...attachments.values()] }
}

export async function importPlanningSource(source: PlanningSource, connection: PoolConnection, apply = false,
  beforeWrite?: (before: RowDataPacket[]) => Promise<void>) {
  await connection.beginTransaction()
  try {
    const [before] = await connection.query<RowDataPacket[]>('SELECT CAST(`记录ID` AS CHAR) AS exactId, p.* FROM `企业规划` p ORDER BY `记录ID`' + (apply ? ' FOR UPDATE' : ''))
    const existing = new Map<string, string[]>()
    for (const row of before) {
      const plan = await getPlan(String(row.exactId), connection), key = planningImportKey(plan)
      existing.set(key, [...(existing.get(key) ?? []), plan.id])
    }
    const added: { recordId: string; input: PlanInput }[] = [], matched: { recordId: string; id: string }[] = []
    for (const row of source.rows) {
      const id = existing.get(planningImportKey(row.input))?.shift()
      if (id) matched.push({ recordId: row.recordId, id })
      else added.push(row)
    }
    const summary = { readRows: source.readRows, validRows: source.rows.length, emptyRows: source.emptyRecordIds.length,
      alreadyPresent: matched.length, addedRows: added.length, attachments: source.attachments.length, beforeCount: before.length }
    if (!apply) { await connection.rollback(); return { ...summary, applied: false, records: matched } }
    await beforeWrite?.(before)
    const records = [...matched]
    for (const row of added) {
      const saved = await createPlan(row.input, connection)
      if (planningImportKey(saved) !== planningImportKey(row.input)) throw new Error('导入后字段核对失败。')
      records.push({ recordId: row.recordId, id: saved.id })
    }
    const [after] = await connection.query<RowDataPacket[]>('SELECT CAST(`记录ID` AS CHAR) AS exactId, p.* FROM `企业规划` p ORDER BY `记录ID`')
    const byId = new Map(after.map(row => [String(row.exactId), JSON.stringify(row)]))
    if (after.length !== before.length + added.length || before.some(row => byId.get(String(row.exactId)) !== JSON.stringify(row))) throw new Error('原有记录或导入条数核对失败。')
    await connection.commit()
    return { ...summary, applied: true, afterCount: after.length, records }
  } catch (error) { await connection.rollback(); throw error }
}

async function main() {
  const sourceIndex = process.argv.indexOf('--source')
  if (sourceIndex < 0 || !process.argv[sourceIndex + 1]) throw new Error('请提供 --source <快照目录>；默认只预览，--apply 才写入。')
  const directory = resolve(process.argv[sourceIndex + 1]!), source = await readPlanningSource(directory)
  const apply = process.argv.includes('--apply'), connection = await database.getConnection()
  const runDirectory = join(directory, 'runs', randomUUID())
  try {
    const result = await importPlanningSource(source, connection, apply, async before => {
      await mkdir(runDirectory, { recursive: true, mode: 0o700 })
      await writeFile(join(runDirectory, 'before.json'), JSON.stringify(before, null, 2), { flag: 'wx', mode: 0o600 })
      await writeFile(join(runDirectory, 'normalized.json'), JSON.stringify({ revision: source.revision, rows: source.rows, emptyRecordIds: source.emptyRecordIds }, null, 2), { flag: 'wx', mode: 0o600 })
      const attachmentDirectory = join(config.uploadDirectory, '.enterprise-planning-attachments')
      await mkdir(attachmentDirectory, { recursive: true, mode: 0o700 })
      for (const file of source.attachments) {
        const path = join(attachmentDirectory, file.filename)
        try { await writeFile(path, file.data, { flag: 'wx', mode: 0o600 }) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !(await readFile(path)).equals(file.data)) throw error
        }
      }
    })
    if (apply) await writeFile(join(runDirectory, 'result.json'), JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 })
    console.log(JSON.stringify({ ...result, ...(apply ? { auditDirectory: runDirectory } : {}) }))
  } finally { connection.release() }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main() } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  finally { await database.end() }
}
