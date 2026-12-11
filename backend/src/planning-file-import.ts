import { createHash } from 'node:crypto'
import type { PoolConnection, ResultSetHeader } from 'mysql2/promise'
import { config } from './config.js'
import { database } from './db.js'
import { categoryOrder, parsePlan, PlanningError, seasons, type PlanInput } from './enterprise-planning.js'
import { dateValue } from './promotion-import.js'
import { readSpreadsheetTable } from './spreadsheet-import.js'
import { UploadValidationError } from './uploads.js'

export const planningFileHeaders = ['预热时间', '上新时间', '上新总量', '核心季节', '营销重点', '备注',
  ...categoryOrder, '趋势&需求(上装)', '趋势&需求(下装)', '趋势&需求(外套)', '趋势备注']
const aliases: Record<string, string> = {
  预热日期: '预热时间', 上新日期: '上新时间', 上市日期: '上新时间', 季节: '核心季节',
  营销主题: '营销重点', T恤: 'T恤', T恤衫: 'T恤', 'T-shirt': 'T恤', 'T-shirt衫': 'T恤', 't恤': 'T恤',
  马甲: '马夹', '背心/吊带': '背心吊带', '雪纺衫／蕾丝衫': '雪纺衫/蕾丝衫',
  '棉衣／棉服': '棉衣/棉服',
  ...Object.fromEntries(['上装', '下装', '外套'].flatMap(name => [
    [`趋势&需求（${name}）`, `趋势&需求(${name})`], [`趋势需求(${name})`, `趋势&需求(${name})`],
    [`趋势需求（${name}）`, `趋势&需求(${name})`],
  ])),
}
const blank = (value: unknown) => value == null || ['', '-', '--', '—'].includes(String(value).trim())
const text = (value: unknown) => blank(value) ? '' : String(value).trim()

export function parsePlanningFile(content: Buffer, filename: string, categories: readonly string[] = categoryOrder, totalCategories: readonly string[] = categories) {
  const headers = ['预热时间', '上新时间', '上新总量', '核心季节', '营销重点', '备注', ...categories,
    '趋势&需求(上装)', '趋势&需求(下装)', '趋势&需求(外套)', '趋势备注']
  const source = readSpreadsheetTable(content, filename, [], { optionalHeaders: headers, aliases, minimumMatches: 2, maxRows: 5000 })
  const inputs: PlanInput[] = []
  let emptyRows = source.skippedRows
  for (const row of source.rows) {
    const at = (name: string) => headers.indexOf(name)
    const cell = (name: string) => row.values[at(name)]
    const value = (name: string) => text(cell(name))
    const date = (name: string) => {
      const raw = cell(name)
      if (blank(raw) || ['日期待定', '待定'].includes(text(raw))) return null
      const serial = typeof raw === 'string' && /^\d{5}(?:\.\d+)?$/.test(raw.trim()) ? Number(raw) : raw
      return dateValue(serial, typeof serial === 'number' && serial < 1000000 ? 'yyyy-mm-dd' : row.numberFormats[at(name)]!, source.date1904)
    }
    try {
      const selected = value('核心季节') === '四季' ? seasons : value('核心季节').split(/[/、,，;；\s|&+]+/).filter(Boolean)
        .flatMap(part => /^[春夏秋冬]{2,4}$/.test(part) ? [...part].map(char => char + '季') : [part.length === 1 ? part + '季' : part])
      const input = parsePlan({ warmupOverride: date('预热时间'), launchDate: date('上新时间'), seasons: [...new Set(selected)],
        marketingFocus: value('营销重点'), notes: value('备注'),
        categoryPlans: Object.fromEntries(categories.map(name => [name, value(name)])),
        trendDemands: { tops: value('趋势&需求(上装)'), bottoms: value('趋势&需求(下装)'), outerwear: value('趋势&需求(外套)') },
        trendNotes: value('趋势备注') }, categories, totalCategories)
      if (!input.launchDate && !input.warmupOverride && !input.seasons.length && !input.marketingFocus && !input.notes
        && !Object.keys(input.categoryPlans).length && !Object.values(input.trendDemands).some(Boolean) && !input.trendNotes) { emptyRows++; continue }
      inputs.push(input)
    } catch (error) {
      if (error instanceof UploadValidationError || error instanceof PlanningError) throw new UploadValidationError(`${row.location}：${error.message}`)
      throw error
    }
  }
  if (!inputs.length) throw new UploadValidationError('表格没有有效规划 请填写日期、品类数量或规划内容后重试')
  return { inputs, emptyRows, readRows: source.rows.length + source.skippedRows }
}

export async function importPlanningFile(parsed: ReturnType<typeof parsePlanningFile>, existingConnection?: PoolConnection) {
  const connection = existingConnection ?? await database.getConnection()
  const lock = 'planning-file:' + createHash('sha256').update(JSON.stringify([config.database.host, config.database.port, config.database.name])).digest('hex').slice(0, 40)
  let locked = false, transaction = false
  try {
    const [locks] = await connection.query<import('mysql2').RowDataPacket[]>('SELECT GET_LOCK(?, 0) AS acquired', [lock])
    locked = Number(locks[0]?.acquired) === 1
    if (!locked) throw new PlanningError(409, 'PLANNING_IMPORT_BUSY', '已有规划文件正在导入 请稍后重试')
    await connection.beginTransaction(); transaction = true
    const inputs = parsed.inputs
    for (let offset = 0; offset < inputs.length; offset += 250) {
      const values = inputs.slice(offset, offset + 250).map(input => [input.warmupOverride, input.launchDate, input.launchTotal,
        JSON.stringify(input.seasons), input.marketingFocus || null, JSON.stringify(input.categoryPlans), JSON.stringify(input.trendDemands), input.trendNotes || null, input.notes || null])
      await connection.query<ResultSetHeader>('INSERT INTO `企业规划` (`预热日期`,`上新日期`,`上新总量`,`核心季节`,`营销重点`,`品类计划`,`趋势需求`,`趋势备注`,`备注`) VALUES ?', [values])
    }
    await connection.commit(); transaction = false
    return { addedRows: inputs.length, emptyRows: parsed.emptyRows, readRows: parsed.readRows }
  } catch (error) { if (transaction) await connection.rollback(); throw error }
  finally {
    if (locked) await connection.query('SELECT RELEASE_LOCK(?)', [lock]).catch(() => {})
    if (!existingConnection) connection.release()
  }
}
