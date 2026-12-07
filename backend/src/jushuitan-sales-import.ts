import { resetInventoryOrderOverrides } from './inventory-order-lifecycle.js'
import { createHash } from 'node:crypto'
import type { RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'
import { config } from './config.js'
import { writeImportBatches, type ImportProgress } from './import-batches.js'
import { dateValue, decimalValue } from './promotion-import.js'
import { readSpreadsheetTable } from './spreadsheet-import.js'
import type { UploadImportControl } from './upload-history.js'
import { UploadValidationError } from './uploads.js'
import { notifyJushuitanSalesImported } from './taobao-source-events.js'

export const jushuitanSalesColumns = ['渠道', '类型', '日期', '商品编码', '款式编码', '国标码', '供应商', '颜色规格', '商品名称', '商品简称',
  '产品分类', '虚拟分类', '品牌', '基本售价', '市场吊牌价', '渠道编码', '实发单数', '销售单数', '退货单数', '销售数量', '实发数量',
  '实发金额', '销售金额', '退货数量', '实退数量', '退货金额', '实退金额', '净销量', '净销售额', '已付金额', '优惠金额', '运费收入', '运费支出'] as const
const integers = new Set(['实发单数', '销售单数', '退货单数', '销售数量', '实发数量', '退货数量', '实退数量', '净销量'])
const decimals = new Set(['基本售价', '市场吊牌价', '实发金额', '销售金额', '退货金额', '实退金额', '净销售额', '已付金额', '优惠金额', '运费收入', '运费支出'])
const identifiers = new Set(['商品编码', '款式编码', '国标码', '渠道编码'])
const shortText = new Set(['渠道', '类型', '品牌', ...identifiers])
const text = (value: unknown) => value == null ? '' : String(value).trim()
const missing = (value: unknown) => ['', '-', '--', '—'].includes(text(value))
interface SalesRow { values: Array<string | null>; hash: string }
export interface ParsedJushuitanSales { rows: SalesRow[]; readRows: number; skippedRows: number; duplicateRows: number }

function integer(value: unknown, field: string) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new UploadValidationError(`${field}须为完整整数 大整数请设置为文本`)
  const raw = text(value)
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.0+)?$/.test(raw) || raw.length > 100) throw new UploadValidationError(`${field}须为整数`)
  const n = BigInt(raw.replace(/,/g, '').replace(/\.0+$/, ''))
  if (n < -9223372036854775808n || n > 9223372036854775807n) throw new UploadValidationError(`${field}超出数据库整数范围`)
  return n.toString()
}

export function parseJushuitanSalesFile(content: Buffer, filename: string): ParsedJushuitanSales {
  const source = readSpreadsheetTable(content, filename, jushuitanSalesColumns)
  const rows: SalesRow[] = [], seen = new Set<string>()
  let skippedRows = source.skippedRows, duplicateRows = 0
  for (const row of source.rows) {
    if (missing(row.values[3]) && row.values.slice(0, 3).some(value => ['合计', '总计', '汇总'].includes(text(value)))) { skippedRows++; continue }
    try {
      const values = jushuitanSalesColumns.map((field, index): string | null => {
        const value = row.values[index], format = row.numberFormats[index]!
        if (field === '日期') return dateValue(value, format, source.date1904)
        if (field === '商品编码' && missing(value)) throw new UploadValidationError('商品编码不能为空')
        if (missing(value)) return null
        if (integers.has(field)) return integer(value, field)
        if (decimals.has(field)) return decimalValue(typeof value === 'string' ? value.trim().replace(/^([+-]?)\s*[¥￥]\s*/, '$1') : value, field, 4)
        if (identifiers.has(field) && typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) {
          throw new UploadValidationError(`${field}数值不完整 请设置为文本后重新导出`)
        }
        const result = identifiers.has(field) && typeof value === 'number' && /^0+$/.test(format) ? String(value).padStart(format.length, '0') : text(value)
        if ((shortText.has(field) ? /[\x00-\x1f\x7f]/ : /\x00/).test(result) || [...result].length > (shortText.has(field) ? 255 : 65535) || Buffer.byteLength(result, 'utf8') > 65535) {
          throw new UploadValidationError(`${field}文本过长或含无效字符`)
        }
        return result
      })
      const hash = createHash('sha256').update(JSON.stringify(values)).digest('hex')
      if (seen.has(hash)) { duplicateRows++; continue }
      seen.add(hash); rows.push({ values, hash })
    } catch (error) {
      if (error instanceof UploadValidationError) throw new UploadValidationError(`${row.location}：${error.message}`)
      throw error
    }
  }
  if (!rows.length) throw new UploadValidationError('表格没有可导入的聚水潭销售记录')
  return { rows, readRows: source.rows.length + source.skippedRows, skippedRows, duplicateRows }
}

export async function importJushuitanSales(parsed: ParsedJushuitanSales, onProgress?: (progress: ImportProgress) => void,
  control?: UploadImportControl, pool: Pick<typeof database, 'getConnection'> = database) {
  const connection = await pool.getConnection()
  const lock = 'jst-sales:' + createHash('sha256').update(JSON.stringify([config.database.host, config.database.port, config.database.name])).digest('hex').slice(0, 48)
  let locked = false, destroyed = false, processed = 0, uploadedRows = 0, duplicateRows = parsed.duplicateRows
  try {
    const [locks] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?,0) AS acquired', [lock])
    locked = Number(locks[0]?.acquired) === 1
    if (!locked) throw new UploadValidationError('已有聚水潭销售文件正在导入 请稍后重试')
    await connection.beginTransaction()
    try {
      const batches = await writeImportBatches(parsed.rows, async batch => {
        const [existing] = await connection.query<RowDataPacket[]>('SELECT HEX(`数据指纹`) AS hash FROM `聚水潭销售` WHERE `数据指纹` IN (?)', [batch.map(row => Buffer.from(row.hash, 'hex'))])
        const known = new Set(existing.map(row => String(row.hash).toLowerCase()))
        const added = batch.filter(row => !known.has(row.hash))
        if (added.length) await connection.query('INSERT INTO `聚水潭销售` (' + [...jushuitanSalesColumns, '数据指纹'].map(field => '`' + field + '`').join(',') + ') VALUES ?', [added.map(row => [...row.values, Buffer.from(row.hash, 'hex')])])
        uploadedRows += added.length; duplicateRows += batch.length - added.length; processed += batch.length
      }, onProgress, control?.shouldStop)
      const stopped = control ? await control.shouldStop() : false
      if (control) await control.finish(connection, processed, parsed.rows.length, stopped)
      if (uploadedRows > 0) await resetInventoryOrderOverrides(connection)
    await connection.commit()
      if (uploadedRows > 0) notifyJushuitanSalesImported()
      return { table: '聚水潭销售' as const, rows: processed, readRows: parsed.readRows, uploadedRows, updatedRows: 0,
        duplicateRows, skippedRows: parsed.skippedRows, batches, ...(stopped ? { stopped: true } : {}) }
    } catch (error) { await connection.rollback(); throw error }
  } finally {
    if (locked) { try { await connection.query('SELECT RELEASE_LOCK(?)', [lock]) } catch { connection.destroy(); destroyed = true } }
    if (!destroyed) connection.release()
  }
}
