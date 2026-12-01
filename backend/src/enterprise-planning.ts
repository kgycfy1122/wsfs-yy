import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'

export const categoryGroups = [
  { label: '上装', categories: ['T恤', '衬衫', '针织上衣', '针织开衫', '背心吊带', '雪纺衫/蕾丝衫', '卫衣', '毛衣'] },
  { label: '外套', categories: ['短外套', '风衣', '西装', '马夹', '皮衣', '棉衣/棉服', '羽绒服', '皮草'] },
  { label: '下装', categories: ['半身裙', '休闲裤', '牛仔裤'] },
  { label: '连体 / 套装', categories: ['连衣裙', '时尚套装'] },
]
export const seasons = ['春季', '夏季', '秋季', '冬季']
export const categoryOrder = ['连衣裙', '时尚套装', 'T恤', '针织开衫', '针织上衣', '背心吊带', '衬衫', '雪纺衫/蕾丝衫', '马夹', '卫衣', '毛衣', '短外套', '风衣', '西装', '皮衣', '棉衣/棉服', '羽绒服', '皮草', '半身裙', '休闲裤', '牛仔裤']
const categories = new Set(categoryGroups.flatMap(group => group.categories))
export const fillPalette = [
  { value: '#F0F0F2', label: '浅灰' }, { value: '#E9F6ED', label: '浅绿' },
  { value: '#EAF0FF', label: '浅蓝' }, { value: '#F1EDFF', label: '浅紫' },
  { value: '#FFF5D6', label: '浅黄' }, { value: '#FBEDE6', label: '浅橙' },
]
const fillColors = new Set(fillPalette.map(color => color.value))
export const fillColumnKeys = ['warmupDate', 'launchDate', 'launchTotal', 'seasons', 'marketingFocus', 'notes',
  ...categoryOrder.map(name => 'category:' + name), 'trend:tops', 'trend:bottoms', 'trend:outerwear', 'trendNotes']
export interface ColumnFillChange { columnFills: Record<string, string>; version: number }
type Store = Pick<Pool, 'query' | 'execute'>

export class PlanningError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message) }
}

export interface PlanInput {
  warmupOverride: string | null
  launchDate: string | null
  launchTotal: number | null
  seasons: string[]
  marketingFocus: string
  categoryPlans: Record<string, string>
  trendDemands: { tops: string; bottoms: string; outerwear: string }
  trendNotes: string
  notes: string
  rowFill?: string | null
}

function parseFill(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !fillColors.has(value.toUpperCase())) throw new PlanningError(400, 'INVALID_FILL', '请选择现有填色，或清除颜色。')
  return value.toUpperCase()
}
export function parseColumnFills(value: unknown, version: unknown): ColumnFillChange {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || typeof version !== 'number' || !Number.isInteger(version) || version < 0 || version > 4294967294) {
    throw new PlanningError(400, 'INVALID_FILL', '列填色或版本无效。')
  }
  const columnFills: Record<string, string> = {}
  for (const [key, color] of Object.entries(value)) {
    if (!fillColumnKeys.includes(key)) throw new PlanningError(400, 'INVALID_FILL', '只能设置现有业务列的颜色。')
    const parsed = parseFill(color)
    if (parsed) columnFills[key] = parsed
  }
  return { columnFills, version }
}
export async function getColumnFills(store: Store = database) {
  const [rows] = await store.query<(RowDataPacket & { columnFills: Record<string, string>; fillVersion: number })[]>(
    'SELECT `列填色` AS columnFills, `版本` AS fillVersion FROM `企业规划表格设置` WHERE `设置ID`=1')
  return rows[0] ? { columnFills: rows[0].columnFills, fillVersion: rows[0].fillVersion } : { columnFills: {}, fillVersion: 0 }
}

export function calculateLaunchTotal(input: Pick<PlanInput, 'launchDate' | 'categoryPlans'>) {
  if (!input.launchDate) return null
  return categoryOrder.reduce((total, category) => {
    // Quantity may be followed by notes on subsequent lines; never parse price ranges or arbitrary text.
    const firstLine = (input.categoryPlans[category] ?? '').split(/\r?\n/, 1)[0]!.trim()
    const quantity = /^(\d+)(?:\s*[款件])?$/.exec(firstLine)
    return total + (quantity ? Number(quantity[1]) : 0)
  }, 0)
}

export function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '1000-01-01' && value <= '9999-12-31'
    && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}

export function parsePlan(body: unknown): PlanInput {
  const invalid = (message: string): never => { throw new PlanningError(400, 'INVALID_PLAN', message) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid('规划格式无效。')
  const input = body as Record<string, unknown>
  const keys = ['warmupOverride', 'launchDate', 'launchTotal', 'seasons', 'marketingFocus', 'categoryPlans', 'trendDemands', 'trendNotes', 'notes', 'rowFill', 'version']
  if (Object.keys(input).some(key => !keys.includes(key))) return invalid('包含不支持的规划字段。')
  const text = (key: string, label: string, limit: number) => {
    if (input[key] === undefined || input[key] === null) return ''
    if (typeof input[key] !== 'string') return invalid(`${label}须为文本。`)
    const value = (input[key] as string).trim()
    if (value.length > limit) return invalid(`${label}不能超过${limit}字。`)
    return value
  }
  const launchDate = text('launchDate', '上新日期', 10) || null
  if (launchDate && !validDate(launchDate)) return invalid('上新日期无效。')
  const warmupOverride = text('warmupOverride', '预热日期', 10) || null
  if (warmupOverride && !validDate(warmupOverride)) return invalid('预热日期无效。')
  const suppliedTotal = input.launchTotal ?? null
  if (suppliedTotal !== null && (typeof suppliedTotal !== 'number' || !Number.isInteger(suppliedTotal) || suppliedTotal < 0 || suppliedTotal > 4294967295)) return invalid('上新总量须为0至4294967295之间的整数。')
  const selectedSeasons = input.seasons ?? []
  if (!Array.isArray(selectedSeasons) || selectedSeasons.length > 4 || selectedSeasons.some(value => typeof value !== 'string' || !seasons.includes(value))) return invalid('核心季节无效。')
  const plans = input.categoryPlans ?? {}
  if (!plans || typeof plans !== 'object' || Array.isArray(plans)) return invalid('品类计划格式无效。')
  const categoryPlans: Record<string, string> = {}
  for (const [key, value] of Object.entries(plans)) {
    if (!categories.has(key) || typeof value !== 'string' || value.length > 200) return invalid('品类计划须使用现有品类，每项不超过200字。')
    if (value.trim()) categoryPlans[key] = value.trim()
  }
  const launchTotal = calculateLaunchTotal({ launchDate, categoryPlans })
  if (launchTotal !== null && (!Number.isSafeInteger(launchTotal) || launchTotal > 4294967295)) return invalid('品类合计的上新总量不能超过4294967295。')
  const demands = input.trendDemands ?? {}
  if (!demands || typeof demands !== 'object' || Array.isArray(demands)) return invalid('趋势需求格式无效。')
  const trendDemands = { tops: '', bottoms: '', outerwear: '' }
  for (const [key, value] of Object.entries(demands)) {
    if (!Object.hasOwn(trendDemands, key) || typeof value !== 'string' || value.length > 1000) return invalid('趋势需求仅支持上装、下装和外套，每项不超过1000字。')
    trendDemands[key as keyof typeof trendDemands] = value.trim()
  }
  return { warmupOverride, launchDate, launchTotal, trendDemands,
    seasons: [...new Set(selectedSeasons)] as string[], categoryPlans,
    marketingFocus: text('marketingFocus', '营销重点', 1000), trendNotes: text('trendNotes', '趋势备注', 1000),
    notes: text('notes', '备注', 1000), ...(Object.hasOwn(input, 'rowFill') ? { rowFill: parseFill(input.rowFill) } : {}) }
}

interface PlanRow extends RowDataPacket, PlanInput { id: string; version: number; createdAt: Date; updatedAt: Date }
const columns = 'CAST(`记录ID` AS CHAR) AS id, DATE_FORMAT(`预热日期`, \'%Y-%m-%d\') AS warmupOverride, DATE_FORMAT(`上新日期`, \'%Y-%m-%d\') AS launchDate, `上新总量` AS launchTotal, `核心季节` AS seasons, COALESCE(`营销重点`, \'\') AS marketingFocus, `品类计划` AS categoryPlans, `趋势需求` AS trendDemands, COALESCE(`趋势备注`, \'\') AS trendNotes, COALESCE(`备注`, \'\') AS notes, `行填色` AS rowFill, `版本` AS version, `创建时间` AS createdAt, `更新时间` AS updatedAt'
function publicPlan(row: PlanRow) {
  const parsed = { ...row, seasons: row.seasons ?? [], categoryPlans: row.categoryPlans ?? {}, trendDemands: {
    tops: row.trendDemands?.tops ?? '', bottoms: row.trendDemands?.bottoms ?? '', outerwear: row.trendDemands?.outerwear ?? '',
  } }
  let warmupDate: string | null = null
  if (row.launchDate) {
    const date = new Date(row.launchDate + 'T00:00:00Z')
    date.setUTCDate(date.getUTCDate() - 7)
    warmupDate = date.toISOString().slice(0, 10)
  }
  return { ...parsed, launchTotal: calculateLaunchTotal(parsed), warmupDate: row.warmupOverride || warmupDate, categoryCount: Object.values(parsed.categoryPlans).filter(Boolean).length }
}

export async function getPlan(id: string, store: Store = database) {
  const [rows] = await store.execute<PlanRow[]>(`SELECT ${columns} FROM \`企业规划\` WHERE \`记录ID\` = ?`, [id])
  if (!rows[0]) throw new PlanningError(404, 'PLAN_NOT_FOUND', '规划不存在，请刷新列表。')
  return publicPlan(rows[0])
}

export async function listPlans(query: { search: string; year: string; season: string }, store: Store = database) {
  const conditions: string[] = [], params: string[] = []
  if (query.search) {
    const pattern = '%' + query.search.replace(/[!%_]/g, '!$&') + '%'
    conditions.push("(`营销重点` LIKE ? ESCAPE '!' OR `备注` LIKE ? ESCAPE '!')")
    params.push(pattern, pattern)
  }
  if (query.year) { conditions.push('`上新日期` BETWEEN ? AND ?'); params.push(query.year + '-01-01', query.year + '-12-31') }
  if (query.season) { conditions.push('JSON_CONTAINS(`核心季节`, ?)'); params.push(JSON.stringify(query.season)) }
  const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : ''
  const [rows] = await store.query<PlanRow[]>(`SELECT ${columns} FROM \`企业规划\`${where} ORDER BY \`记录ID\` ASC`, params)
  const [years] = await store.query<RowDataPacket[]>('SELECT DISTINCT YEAR(`上新日期`) AS year FROM `企业规划` WHERE `上新日期` IS NOT NULL ORDER BY year DESC')
  return { plans: rows.map(publicPlan), total: rows.length, years: years.map(row => String(row.year)), categoryGroups, categoryOrder, seasons,
    ...await getColumnFills(store), fillPalette }
}

function values(input: PlanInput) {
  const launchTotal = calculateLaunchTotal(input)
  if (launchTotal !== null && (!Number.isSafeInteger(launchTotal) || launchTotal > 4294967295)) throw new PlanningError(400, 'INVALID_PLAN', '品类合计的上新总量不能超过4294967295。')
  return [input.warmupOverride, input.launchDate, launchTotal, JSON.stringify(input.seasons), input.marketingFocus || null,
    JSON.stringify(input.categoryPlans), JSON.stringify(input.trendDemands), input.trendNotes || null, input.notes || null]
}

export async function createPlan(input: PlanInput, store: Store = database) {
  const [result] = await store.execute<ResultSetHeader>('INSERT INTO `企业规划` (`预热日期`,`上新日期`,`上新总量`,`核心季节`,`营销重点`,`品类计划`,`趋势需求`,`趋势备注`,`备注`,`行填色`) VALUES (?,?,?,?,?,?,?,?,?,?)', [...values(input), input.rowFill == null ? null : parseFill(input.rowFill)])
  return getPlan(String(result.insertId), store)
}

export async function updatePlan(id: string, version: number, input: PlanInput, store: Store = database) {
  const [result] = await store.execute<ResultSetHeader>('UPDATE `企业规划` SET `预热日期`=?,`上新日期`=?,`上新总量`=?,`核心季节`=?,`营销重点`=?,`品类计划`=?,`趋势需求`=?,`趋势备注`=?,`备注`=?,`行填色`=IF(?,?,`行填色`),`版本`=`版本`+1 WHERE `记录ID`=? AND `版本`=?', [...values(input), Object.hasOwn(input, 'rowFill'), input.rowFill == null ? null : parseFill(input.rowFill), id, version])
  if (!result.affectedRows) {
    await getPlan(id, store)
    throw new PlanningError(409, 'PLAN_CONFLICT', '此规划已被其他人修改。请保留当前输入，关闭编辑并刷新后重新打开。')
  }
  return getPlan(id, store)
}

export async function deletePlan(id: string, version: number, store: Store = database) {
  const [result] = await store.execute<ResultSetHeader>('DELETE FROM `企业规划` WHERE `记录ID`=? AND `版本`=?', [id, version])
  if (!result.affectedRows) {
    await getPlan(id, store)
    throw new PlanningError(409, 'PLAN_CONFLICT', '这条规划已被其他人修改，未删除。请刷新后重试。')
  }
}

export async function updatePlans(changes: { id: string; version: number; input: PlanInput }[], existingConnection?: PoolConnection, fills?: ColumnFillChange) {
  const connection = existingConnection ?? await database.getConnection()
  try {
    await connection.beginTransaction()
    if (fills) {
      const { columnFills, version } = parseColumnFills(fills.columnFills, fills.version)
      const conflict = () => new PlanningError(409, 'FILL_CONFLICT', '列填色已被其他人修改，请保留当前输入，取消编辑并刷新后重试。')
      if (version === 0) {
        try { await connection.execute('INSERT INTO `企业规划表格设置` (`设置ID`,`列填色`,`版本`) VALUES (1,?,1)', [JSON.stringify(columnFills)]) }
        catch (error) { if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw conflict(); throw error }
      } else {
        const [updated] = await connection.execute<ResultSetHeader>('UPDATE `企业规划表格设置` SET `列填色`=?,`版本`=`版本`+1 WHERE `设置ID`=1 AND `版本`=?', [JSON.stringify(columnFills), version])
        if (!updated.affectedRows) throw conflict()
      }
    }
    const plans = []
    // Lock records in the same order across requests to avoid inverse lock ordering.
    for (const change of [...changes].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1)) {
      plans.push(await updatePlan(change.id, change.version, change.input, connection))
    }
    const formatting = await getColumnFills(connection)
    await connection.commit()
    return { plans, ...formatting }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    if (!existingConnection) connection.release()
  }
}
