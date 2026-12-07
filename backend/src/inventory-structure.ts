import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'

export interface InventoryStructureItem { label: string; value: number }
export const defaultInventoryStructure = [
  { key: 'sales-level', label: '销售层级', items: [
    { label: '滞销款', value: 67331 }, { label: '零动销款', value: 31343 },
    { label: '平销款', value: 27717 }, { label: '潜力款', value: 16658 }, { label: '热卖款', value: 999 },
  ] },
  { key: 'category', label: '产品分类', items: [
    { label: 'T恤', value: 26069 }, { label: '毛针织衫', value: 25987 },
    { label: '毛衣', value: 16289 }, { label: '', value: 15574 }, { label: '其他', value: 60129 },
  ] },
  { key: 'new-old', label: '新老品', items: [{ label: '老品', value: 129028 }, { label: '新品', value: 15020 }] },
  { key: 'current-year', label: '本年新款', items: [{ label: '本年新款', value: 84345 }, { label: '往年老款', value: 59703 }] },
  { key: 'season', label: '季节', items: [
    { label: '仲秋', value: 43705 }, { label: '盛夏', value: 31637 },
    { label: '初夏', value: 16162 }, { label: '初冬', value: 15831 }, { label: '其他', value: 36713 },
  ] },
  { key: 'source', label: '款式来源', items: [
    { label: '自研款', value: 82063 }, { label: '外采款', value: 37569 },
    { label: '未标注', value: 15574 }, { label: '跟卖款', value: 8842 },
  ] },
]

export class InventoryStructureError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

export function validateInventoryStructure(key: string, body: unknown) {
  const definition = defaultInventoryStructure.find(dimension => dimension.key === key)
  if (!definition) throw new InventoryStructureError(404, '库存结构分类不存在')
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['version', 'items'].includes(k))) {
    throw new InventoryStructureError(400, '库存结构格式无效')
  }
  const { version, items } = body as { version: unknown; items: unknown }
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0 || version >= 4294967295) {
    throw new InventoryStructureError(400, '库存结构版本无效')
  }
  if (!Array.isArray(items) || items.length > 100) throw new InventoryStructureError(400, '分类项目须为列表且最多100项')
  const validated = items.map((item: unknown): InventoryStructureItem => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(k => !['label', 'value'].includes(k))) {
      throw new InventoryStructureError(400, '分类项目格式无效')
    }
    const { label, value } = item as { label: unknown; value: unknown }
    if (typeof label !== 'string' || [...label.trim()].length > 40 || /[\u0000-\u001f\u007f]/.test(label)) {
      throw new InventoryStructureError(400, '分类名称最多40个字且不能包含控制字符')
    }
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 999999999999) {
      throw new InventoryStructureError(400, '数量须为0至999999999999之间的整数')
    }
    return { label: label.trim(), value }
  })
  if (new Set(validated.map(item => item.label)).size !== validated.length) throw new InventoryStructureError(400, '同一分类下的名称不能重复')
  return { version, items: validated }
}

export async function readInventoryStructure() {
  const [rows] = await database.query<RowDataPacket[]>('SELECT dimension_key, version, items FROM `库存结构设置`')
  return defaultInventoryStructure.map(definition => {
    const row = rows.find(item => item.dimension_key === definition.key)
    const version = row ? Number(row.version) : 0
    const items = row ? validateInventoryStructure(definition.key, { version, items: typeof row.items === 'string' ? JSON.parse(row.items) : row.items }).items : structuredClone(definition.items)
    return { ...definition, items, version }
  })
}

export async function saveInventoryStructure(key: string, input: ReturnType<typeof validateInventoryStructure>, userId: string | undefined) {
  const conflict = () => new InventoryStructureError(409, '该分类已被其他人修改 请取消后重新编辑')
  // Compare-and-swap is scoped to one dimension so different classifications can be saved independently.
  if (input.version === 0) {
    try {
      await database.execute('INSERT INTO `库存结构设置` (dimension_key,version,items,updated_by) VALUES (?,1,?,?)', [key, JSON.stringify(input.items), userId ?? null])
    } catch (error) {
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw conflict()
      throw error
    }
  } else {
    const [result] = await database.execute<ResultSetHeader>('UPDATE `库存结构设置` SET version=version+1,items=?,updated_by=? WHERE dimension_key=? AND version=?', [JSON.stringify(input.items), userId ?? null, key, input.version])
    if (result.affectedRows !== 1) throw conflict()
  }
  const definition = defaultInventoryStructure.find(item => item.key === key)!
  return { key, label: definition.label, items: input.items, version: input.version + 1 }
}
