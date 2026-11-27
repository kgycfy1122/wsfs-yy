import { database } from './db.js'
import { notifyTaobaoSourceChanged } from './taobao-source-events.js'
import { UploadValidationError } from './uploads.js'
import { readSpreadsheetTable } from './spreadsheet-import.js'
import { writeImportBatches, type ImportProgress } from './import-batches.js'
import { ImportRows, type DuplicateGroup } from './import-duplicates.js'
import { auditImages, imageSnapshots, type UploadImportControl } from './upload-history.js'

export const productImageHeaders = ['宝贝ID', '宝贝分类', '淘宝类目', '宝贝一口价', '类目属性', '主图位置1'] as const
export const productImageColumns = ['商品ID', '上新日期', '产品类目', '淘宝类目', '一口价', '季节', '主图'] as const

export interface ProductImageRow {
  productId: string
  arrivalDate: string | null
  productCategory: string | null
  taobaoCategory: string | null
  price: string | null
  season: string | null
  image: string | null
}

export interface ParsedProductImages {
  rows: ProductImageRow[]
  skippedRows: number
  duplicates?: Array<DuplicateGroup<ProductImageRow>>
  duplicateRows?: number
}

const textValue = (value: unknown): string => value == null ? '' : String(value).trim()

function productIdValue(value: unknown): string {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) {
    throw new UploadValidationError('宝贝ID数值不完整，请将该列设为文本并重新导出。')
  }
  const id = textValue(value).replace(/^="(\d+)"$/, '$1').replace(/^'(\d+)$/, '$1')
  if (!/^\d{1,128}$/.test(id) || /^0+$/.test(id)) {
    throw new UploadValidationError('宝贝ID必须是完整的数字文本，不能留空或使用科学计数法。')
  }
  return id
}

const normalizeCategory = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '')
const categoryMappingPairs: ReadonlyArray<readonly [string, string]> = [
  ['背心/吊带', '背心吊带'], ['马甲', '马夹'],
  ['针织开衫', '毛针织衫'], ['针织上衣', '毛针织衫'],
  ['连衣裙', '连衣裙'], ['T恤', 'T恤'], ['卫衣', '卫衣/绒衫'],
  ['毛衣', '毛衣'], ['套装', '时尚套装'], ['半身裙', '半身裙'],
  ['休闲裤', '休闲裤'], ['牛仔裤', '牛仔裤'], ['短外套', '短外套'],
  ['雪纺衫', '蕾丝衫/雪纺衫'], ['披肩', '围巾/丝巾/披肩'],
  ['西装外套', '西装'], ['西装', '西装'], ['风衣', '风衣'], ['皮衣', '皮衣'],
  ['衬衫', '衬衫'], ['皮草', '皮草'], ['环保皮草', '皮草'],
  ['羽绒服', '羽绒服'], ['棉衣', '棉衣/棉服'],
]
const categoryMappings = new Map(categoryMappingPairs.map(([source, target]) => [normalizeCategory(source), normalizeCategory(target)]))
const categoryAliases = [
  ['毛针织衫', '毛衣', '针织衫'], ['棉衣', '棉服', '棉袄', '棉衣棉服'],
  ['马甲', '马夹', '背心马甲', '背心马夹'], ['背心吊带', '吊带背心', '背心', '吊带'],
  ['卫衣绒衫', '卫衣', '绒衫'], ['蕾丝衫雪纺衫', '蕾丝衫', '雪纺衫'],
  ['t恤', 't恤衫'], ['半身裙', '短裙', '中长裙'],
].map((group) => new Set(group.map(normalizeCategory)))

function categoryScore(category: string, target: string): number {
  const name = normalizeCategory(category)
  if (!name || !target) return 0
  if (name === target) return 100
  if (categoryMappings.get(name) === target) return 95
  if (categoryAliases.some((group) => group.has(name) && group.has(target))) return 90
  const shorter = name.length <= target.length ? name : target
  const longer = name.length > target.length ? name : target
  if (shorter.length >= 2 && longer.includes(shorter)) return 60 + shorter.length / longer.length
  const pairs = (text: string) => new Set(Array.from({ length: text.length - 1 }, (_, i) => text.slice(i, i + 2)))
  const left = pairs(name), right = pairs(target)
  const shared = [...left].filter((pair) => right.has(pair)).length
  return shared ? 40 * (2 * shared) / (left.size + right.size) : 0
}

function selectProductCategory(categories: string[], taobaoCategory: string | null): string | null {
  if (categories.length <= 1) return categories[0] || null
  if (!taobaoCategory) throw new UploadValidationError('宝贝分类中存在多个产品类目，但淘宝类目为空，无法匹配。')
  const target = normalizeCategory(taobaoCategory)
  const ranked = categories.map((category) => ({ category, score: categoryScore(category, target) }))
    .sort((left, right) => right.score - left.score)
  const best = ranked[0]!
  if (best.score === 0 || best.score === ranked[1]!.score) {
    const mapped = categoryMappingPairs.filter(([, category]) => normalizeCategory(category) === target)
      .map(([category]) => category)
    return mapped.find((category) => normalizeCategory(category) === target)
      ?? (mapped.length === 1 ? mapped[0]! : taobaoCategory)
  }
  return best.category
}

function categoryValues(value: unknown, taobaoCategory: string | null): Pick<ProductImageRow, 'arrivalDate' | 'productCategory'> {
  const original = textValue(value)
  const dates = new Set<string>()
  const replaceDate = (_match: string, yearText: string, monthText: string, dayText: string) => {
    const year = Number(yearText) + (yearText.length === 2 ? 2000 : 0)
    const month = Number(monthText)
    const day = Number(dayText)
    const date = new Date(Date.UTC(year, month - 1, day))
    if (year < 1900 || year > 2199 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      throw new UploadValidationError(`宝贝分类中的日期“${yearText}-${monthText}-${dayText}”无效。`)
    }
    dates.add(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`)
    return ''
  }
  let remainder = original
    .replace(/(?<!\d)(\d{4}|\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?!\d)/g, replaceDate)
    .replace(/(?<!\d)((?:19|20|21)\d{2})(\d{2})(\d{2})(?!\d)/g, replaceDate)
  if (dates.size > 1) throw new UploadValidationError('宝贝分类中存在多个不同日期，无法确定上新日期。')
  if (!dates.size && /(?:19|20|21)\d{2}\s*[-/.年]/.test(original)) {
    throw new UploadValidationError('宝贝分类中的日期不完整，请使用完整的年、月、日。')
  }
  if (!dates.size && /(?<!\d)\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?(?!\d)/.test(original)) {
    throw new UploadValidationError('宝贝分类中的日期缺少年份，请填写完整日期。')
  }
  if (dates.size) remainder = remainder.replace(/上新(?:日期)?\s*[:：]?/g, '')
  const categories = [...new Set(remainder.split(/[;；,，|｜\r\n]+/)
    .map((part) => part.replace(/^[\s:：>＞/\\]+|[\s:：>＞/\\]+$/g, ''))
    .filter((part) => part && !/^[()（）[\]【】\s]*$/.test(part)))]
  return { arrivalDate: [...dates][0] ?? null, productCategory: selectProductCategory(categories, taobaoCategory) }
}

function taobaoCategoryValue(value: unknown): string | null {
  const source = textValue(value)
  if (!source) return null
  const category = source.split(/[>＞]/).at(-1)?.trim()
  if (!category) throw new UploadValidationError('淘宝类目“>”后没有内容。')
  return category
}

function priceValue(value: unknown): string | null {
  const original = textValue(value)
  if (!original) return null
  const amount = original.replace(/^[¥￥]\s*/, '')
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(amount)) {
    throw new UploadValidationError('宝贝一口价必须是非负金额，千分位分隔符需正确。')
  }
  const source = amount.replace(/,/g, '')
  const match = /^(\d+)(?:\.(\d+))?$/.exec(source)
  if (!match) throw new UploadValidationError('宝贝一口价必须是非负金额。')
  const integer = match[1]!.replace(/^0+(?=\d)/, '')
  if (integer.length > 16) throw new UploadValidationError('宝贝一口价超出数据库金额范围。')
  const fraction = match[2] || ''
  let cents = BigInt(integer) * 100n + BigInt(fraction.slice(0, 2).padEnd(2, '0'))
  if (Number(fraction[2] || 0) >= 5) cents += 1n
  if (cents > 999999999999999999n) throw new UploadValidationError('宝贝一口价超出数据库金额范围。')
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`
}

function seasonValue(value: unknown): string | null {
  const source = textValue(value)
  const seasons = new Set<string>()
  for (const match of source.matchAll(/上市年份季节\s*[:：]\s*(?:\d{4}\s*年?\s*)?(春季|夏季|秋季|冬季|四季|春秋季?|春夏季?|秋冬季?)/g)) {
    seasons.add(match[1]!)
  }
  if (seasons.size > 1) throw new UploadValidationError('类目属性中存在多个不同的上市季节。')
  if (!seasons.size && /上市年份季节\s*[:：]\s*\S/.test(source)) {
    throw new UploadValidationError('无法识别上市年份季节，请检查属性中的季节内容。')
  }
  return [...seasons][0] ?? null
}

export function parseProductImageFile(content: Buffer, filename: string): ParsedProductImages {
  const source = readSpreadsheetTable(content, filename, productImageHeaders)
  const records = new ImportRows<ProductImageRow>()
  let index = 0
  for (const { values, location } of source.rows) {
    try {
      const taobaoCategory = taobaoCategoryValue(values[2])
      const row: ProductImageRow = {
        productId: productIdValue(values[0]), ...categoryValues(values[1], taobaoCategory),
        taobaoCategory, price: priceValue(values[3]),
        season: seasonValue(values[4]), image: textValue(values[5]) || null,
      }
      if ((row.productCategory?.length ?? 0) > 255 || (row.taobaoCategory?.length ?? 0) > 255) {
        throw new UploadValidationError('类目文本超过 255 个字符。')
      }
      records.add([row.productId], { id: `r${index++}`, location, row, values: [row.productId, row.arrivalDate, row.productCategory, row.taobaoCategory, row.price, row.season, row.image] })
    } catch (error) {
      if (error instanceof UploadValidationError) throw new UploadValidationError(`${location}：${error.message}`)
      throw error
    }
  }
  return { ...records.result(), skippedRows: source.skippedRows }
}

export async function importProductImages(parsed: ParsedProductImages, onProgress?: (progress: ImportProgress) => void, control?: UploadImportControl) {
  if (!parsed.rows.length && !control) return { table: '商品主图表' as const, rows: 0, skippedRows: parsed.skippedRows, batches: 0 }
  const connection = await database.getConnection()
  const columns = productImageColumns
  const quote = (column: string) => '`' + column + '`'
  const updates = columns.slice(1).map((column) => `${quote(column)} = COALESCE(VALUES(${quote(column)}), ${quote(column)})`).join(', ')
  const sql = `INSERT INTO \`商品主图表\` (${columns.map(quote).join(', ')}) VALUES ? ON DUPLICATE KEY UPDATE ${updates}`
  let batches = 0, processed = 0, uploadedRows = 0, updatedRows = 0, duplicateRows = parsed.duplicateRows ?? 0, stopped = false
  try {
    await connection.beginTransaction()
    batches = await writeImportBatches(parsed.rows, async (rows) => {
      const ids = rows.map((row) => row.productId)
      const before = control ? await imageSnapshots(connection, ids) : undefined
      const values = rows.map((row) => [row.productId, row.arrivalDate, row.productCategory, row.taobaoCategory, row.price, row.season, row.image])
      await connection.query(sql, [values])
      if (control && before) await auditImages(connection, control, ids, before)
      const after = await imageSnapshots(connection, ids)
      for (const row of rows) {
        const previous = before?.get(row.productId)
        const current = after.get(row.productId)
        if (!previous) uploadedRows++
        else if (current && JSON.stringify(previous.values) === JSON.stringify(current.values)) duplicateRows++
        else updatedRows++
      }
      processed += rows.length
    }, onProgress, control?.shouldStop)
    stopped = control ? await control.shouldStop() : false
    if (control) await control.finish(connection, processed, parsed.rows.length, stopped)
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
  if (uploadedRows + updatedRows > 0) notifyTaobaoSourceChanged()
  const reviewRows = parsed.duplicates?.reduce((sum, group) => sum + group.candidates.length, 0) ?? 0
  return { table: '商品主图表' as const, rows: processed, readRows: processed + duplicateRows + reviewRows + parsed.skippedRows, uploadedRows, updatedRows, duplicateRows, skippedRows: parsed.skippedRows, batches, ...(stopped ? { stopped: true } : {}) }
}
