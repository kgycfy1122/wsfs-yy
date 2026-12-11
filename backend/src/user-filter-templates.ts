import { isDeepStrictEqual } from 'node:util'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'

export interface UserFilterTemplate { id: string; name: string; state: Record<string, string | string[]> }
export class FilterTemplateError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}
const invalid = (message: string): never => { throw new FilterTemplateError(400, 'INVALID_FILTER_TEMPLATE', message) }
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const stringFields = ['season', 'seasonYear', 'level', 'arrivalDate', 'arrivalFrom', 'arrivalTo', 'planFilter', 'adPlanFilter', 'keyword', 'minSales', 'maxSales', 'minPromotion', 'maxPromotion'] as const
const arrayFields = ['selectedCategories', 'adAdjustments', 'spuStatuses', 'cooperations', 'diagnosisStatuses', 'bagAdjustments'] as const
const enums = {
  view: ['sales', 'promotion'], galleryMetricTab: ['sales', 'crowd', 'keyword'],
  period: ['d7', 'd30', 'new7', 'new30'], promotionRange: ['yesterday', 'd7', 'd15'],
  diagnosisTab: ['crowd', 'keyword'], bagAdjustmentTab: ['crowd', 'keyword'], sortOrder: ['asc', 'desc'],
} as const
const salesSorts = ['rankChange', 'salesChange', 'sales', 'uvValue', 'visitors', 'refundRate', 'promotionCost', 'crowdSpend', 'keywordSpend']

export function parseTemplateId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) return invalid('模板标识无效。')
  return value.toLowerCase()
}
export function parseFilterTemplate(value: unknown): UserFilterTemplate {
  if (!record(value) || Object.keys(value).some(key => !['id', 'name', 'state'].includes(key))) return invalid('模板格式无效。')
  const id = parseTemplateId(value.id)
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.trim().length > 40 || /[\u0000-\u001f\u007f]/.test(value.name)) return invalid('模板名称需为1至40字。')
  const source = value.state
  if (!record(source)) return invalid('筛选条件格式无效。')
  const allowed = new Set<string>([...stringFields, ...arrayFields, ...Object.keys(enums), 'sortBy'])
  if (Object.keys(source).some(key => !allowed.has(key))) return invalid('筛选条件包含未知字段。')
  const state: UserFilterTemplate['state'] = {}
  for (const key of stringFields) {
    const item = source[key]
    if (typeof item !== 'string' || item.length > 512 || /[\u0000-\u001f\u007f]/.test(item)) return invalid('筛选文本无效或过长。')
    state[key] = item
  }
  for (const key of arrayFields) {
    const items = key === 'bagAdjustments' && source[key] === undefined ? [] : source[key]
    if (!Array.isArray(items) || items.length > 100 || items.some(item => typeof item !== 'string' || item.length > 128 || /[\u0000-\u001f\u007f]/.test(item))) return invalid('筛选选项无效或过多。')
    state[key] = items as string[]
  }
  if ((state.bagAdjustments as string[]).some(item => !['钱袋2', '钱袋3', '钱袋4', '钱袋5'].includes(item))) return invalid('钱袋调整选项无效。')
  for (const [key, choices] of Object.entries(enums)) {
    const item = key === 'bagAdjustmentTab' && source[key] === undefined ? 'crowd' : source[key]
    if (typeof item !== 'string' || !(choices as readonly string[]).includes(item)) return invalid('筛选维度或周期无效。')
    state[key] = item
  }
  const sorts = state.galleryMetricTab === 'sales' ? salesSorts : ['spend', 'addToCartCost', 'roi']
  if (typeof source.sortBy !== 'string' || !sorts.includes(source.sortBy)) return invalid('排序指标无效。')
  state.sortBy = source.sortBy
  for (const [min, max] of [['minSales', 'maxSales'], ['minPromotion', 'maxPromotion']] as const) {
    for (const key of [min, max]) if (state[key] !== '' && (!Number.isFinite(Number(state[key])) || Number(state[key]) < 0)) return invalid('金额筛选需为非负数。')
    if (state[min] !== '' && state[max] !== '' && Number(state[min]) > Number(state[max])) return invalid('最小金额不能大于最大金额。')
  }
  return { id, name: value.name.trim(), state }
}

function decode(value: unknown): UserFilterTemplate[] {
  if (value === null) return []
  const items: unknown = typeof value === 'string' ? JSON.parse(value) : value
  if (!Array.isArray(items)) throw new Error('Stored filter templates are invalid')
  return items.map(parseFilterTemplate)
}
export async function readUserTemplates(userId: string, executor: Pick<PoolConnection, 'execute'> = database) {
  const [rows] = await executor.execute<RowDataPacket[]>('SELECT taobao_filter_templates FROM users WHERE id = ?', [userId])
  if (!rows[0]) throw new FilterTemplateError(401, 'UNAUTHENTICATED', '请先登录。')
  return decode(rows[0].taobao_filter_templates)
}
export async function mutateUserTemplates(userId: string, change: (items: UserFilterTemplate[]) => UserFilterTemplate[]) {
  const connection = await database.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<RowDataPacket[]>('SELECT taobao_filter_templates FROM users WHERE id = ? FOR UPDATE', [userId])
    if (!rows[0]) throw new FilterTemplateError(401, 'UNAUTHENTICATED', '请先登录。')
    const templates = change(decode(rows[0].taobao_filter_templates))
    await connection.execute('UPDATE users SET taobao_filter_templates = ? WHERE id = ?', [JSON.stringify(templates), userId])
    await connection.commit()
    return templates
  } catch (error) { await connection.rollback(); throw error }
  finally { connection.release() }
}
export function addUserTemplate(items: UserFilterTemplate[], item: UserFilterTemplate, migrate: boolean) {
  const sameId = items.find(existing => existing.id === item.id)
  if (sameId) {
    if (isDeepStrictEqual(sameId.state, item.state) && (sameId.name === item.name || migrate)) return items
    throw new FilterTemplateError(409, 'TEMPLATE_CONFLICT', '模板已存在且内容不同，请重新读取后重试。')
  }
  if (items.some(existing => existing.name === item.name)) {
    if (!migrate) throw new FilterTemplateError(409, 'TEMPLATE_NAME_TAKEN', '该名称已存在，请换一个名称。')
    let index = 1
    let name: string
    do { const suffix = `（本地${index++}）`; name = item.name.slice(0, 40 - suffix.length) + suffix }
    while (items.some(existing => existing.name === name))
    item = { ...item, name }
  }
  return [...items, item]
}
