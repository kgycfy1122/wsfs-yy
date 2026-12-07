import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

export function inventoryCategories(rows: Array<{ styleCode: unknown; category: unknown }>) {
  const values = new Map<string, Set<string>>()
  for (const row of rows) {
    const style = typeof row.styleCode === 'string' ? row.styleCode.trim() : ''
    const category = typeof row.category === 'string' ? row.category.trim() : ''
    if (!style || !category) continue
    const categories = values.get(style) ?? new Set<string>()
    categories.add(category); values.set(style, categories)
  }
  // One style with conflicting product categories must not be assigned arbitrarily.
  const byStyle = new Map([...values].map(([style, categories]) => [style, categories.size === 1 ? [...categories][0]! : null]))
  return { byStyle, categories: [...new Set([...byStyle.values()].filter((value): value is string => value !== null))].sort() }
}

export async function readInventoryCategories(executor: Pick<PoolConnection, 'query'>) {
  const [rows] = await executor.query<RowDataPacket[]>('SELECT `款号` AS styleCode, `产品类目` AS category FROM `SPU明细`')
  return inventoryCategories(rows as Array<RowDataPacket & { styleCode: unknown; category: unknown }>)
}
