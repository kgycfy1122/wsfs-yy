import type { JushuitanRecord } from './jushuitan-client.js'

export type InventoryPatch = Record<string, string | null>
export const productQueryFields = 'sku_id,autoid,modified,i_id,name,properties_value,color,labels,pic,pic_big,brand,vc_name,stock_disabled,bin'
export const productColumns = ['图片', '款式编码', '商品名称', '颜色及规格', '颜色', '规格', '商品标签', '库存同步', '主仓位', '品牌', '虚拟分类', '修改时间']
export const stockColumns = ['实际库存数', '订单占有数', '采购在途数', '库存锁定数', '安全库存下限', '安全库存上限',
  '仓库待发数', '销退仓库存', '进货仓库存', '调拨在途数', '销退在途数', '虚拟库存数', '库存更新时间']

export function skuOf(row: JushuitanRecord) {
  if (typeof row.sku_id !== 'string' || !row.sku_id.length || row.sku_id.length > 255) throw new Error('聚水潭商品编码缺失或长度无效')
  return row.sku_id
}

export function integerString(value: unknown, field: string, unsigned = false) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error(`${field}不是安全整数`)
  const text = String(value)
  if (!/^-?\d+$/.test(text)) throw new Error(`${field}不是整数`)
  const n = BigInt(text)
  if (n < (unsigned ? 0n : -9223372036854775808n) || n > (unsigned ? 18446744073709551615n : 9223372036854775807n)) {
    throw new Error(`${field}超出数据库整数范围`)
  }
  return n.toString()
}

export function sourceDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) throw new Error('聚水潭修改时间无效')
  const date = new Date(value.replace(' ', 'T') + '+08:00')
  if (!Number.isFinite(date.getTime()) || chinaDateTime(date) !== value) throw new Error('聚水潭修改时间无效')
  return value
}

export function chinaDateTime(date: Date) { return new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ') }
export function shiftSourceDate(value: string, seconds: number) { return chinaDateTime(new Date(new Date(sourceDate(value).replace(' ', 'T') + '+08:00').getTime() + seconds * 1000)) }

function text(value: unknown) {
  if (value === null) return null
  if (typeof value !== 'string') throw new Error('聚水潭文本字段类型无效')
  return value
}

export function productPatch(row: JushuitanRecord): InventoryPatch {
  const patch: InventoryPatch = { 商品编码: skuOf(row) }
  if (Object.hasOwn(row, 'modified')) patch.修改时间 = row.modified === null ? null : sourceDate(row.modified)
  const mapping: Record<string, string> = { i_id: '款式编码', name: '商品名称', properties_value: '颜色及规格',
    labels: '商品标签', bin: '主仓位', brand: '品牌', vc_name: '虚拟分类' }
  for (const [source, target] of Object.entries(mapping)) if (Object.hasOwn(row, source)) patch[target] = text(row[source])
  if (Object.hasOwn(row, 'pic_big') || Object.hasOwn(row, 'pic')) patch.图片 = text(row.pic_big || row.pic || null)
  if (Object.hasOwn(row, 'stock_disabled')) {
    if (row.stock_disabled === null) patch.库存同步 = null
    else {
      const value = integerString(row.stock_disabled, 'stock_disabled')
      const statuses: Record<string, string> = { '0': '启用同步', '1': '禁用同步', '2': '部分禁用' }
      patch.库存同步 = statuses[value] ?? value
    }
  }
  const properties = Object.hasOwn(row, 'properties_value') ? text(row.properties_value) : undefined
  if (Object.hasOwn(row, 'color')) patch.颜色 = text(row.color)
  if (properties !== undefined) {
    const delimiter = properties?.search(/[;；]/) ?? -1
    if (delimiter >= 0) {
      if (!patch.颜色) patch.颜色 = properties!.slice(0, delimiter).trim() || null
      patch.规格 = properties!.slice(delimiter + 1).trim() || null
    } else patch.规格 = null
  }
  return patch
}

export function stockPatch(row: JushuitanRecord): InventoryPatch {
  const patch: InventoryPatch = { 商品编码: skuOf(row) }
  const mapping: Record<string, string> = { qty: '实际库存数', order_lock: '订单占有数', purchase_qty: '采购在途数', lock_qty: '库存锁定数',
    min_qty: '安全库存下限', max_qty: '安全库存上限', pick_lock: '仓库待发数', return_qty: '销退仓库存', in_qty: '进货仓库存',
    allocate_qty: '调拨在途数', virtual_qty: '虚拟库存数' }
  for (const [source, target] of Object.entries(mapping)) if (Object.hasOwn(row, source)) {
    patch[target] = row[source] === null ? null : integerString(row[source], source)
  }
  if (Object.hasOwn(row, 'sale_refund_qty')) {
    const value = row.sale_refund_qty
    if (value === null) patch.销退在途数 = null
    else {
      const n = String(value)
      if (!/^-?\d{1,14}(?:\.\d{1,4})?$/.test(n)) throw new Error('sale_refund_qty超出数据库精度')
      patch.销退在途数 = n
    }
  }
  if (Object.hasOwn(row, 'modified')) patch.库存更新时间 = row.modified === null ? null : sourceDate(row.modified)
  return patch
}
