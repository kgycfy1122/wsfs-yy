import { resetInventoryOrderOverrides } from './inventory-order-lifecycle.js'
import { createHash } from 'node:crypto'
import * as XLSX from 'xlsx'
import type { RowDataPacket } from 'mysql2/promise'
import { config } from './config.js'
import { database } from './db.js'
import { writeImportBatches, type ImportProgress } from './import-batches.js'
import { appendInventoryProductStyles } from './inventory-product-styles.js'
import { decimalValue } from './promotion-import.js'
import { readSpreadsheetTable } from './spreadsheet-import.js'
import type { UploadImportControl } from './upload-history.js'
import { UploadValidationError } from './uploads.js'
import { notifyInventoryImported } from './taobao-source-events.js'

const integerFields = ['实际库存数', '订单占有数', '可用数', '建议采购数', '采购在途数', '库存锁定数', '运营云仓可用数',
  '安全库存下限', '安全库存上限', '仓库待发数', '销退仓库存', '进货仓库存', '调拨在途数', '虚拟库存数', '公有可用数',
  '昨天销量', '7天销量', '15天销量', '昨天退货量', '7天退货量', '15天退货量', '7天实发量', '7天实退量', '15天实退量', '15天实发量']
const decimalFields = ['库存可售天数', '安全库存天数下限(交货周期)', '安全库存天数上限', '销退在途数']
const dateFields = ['库存更新时间', '修改时间']
const textLimits: Record<string, number> = { 图片: 4294967295, 款式编码: 255, 商品名称: 65535, 颜色及规格: 65535,
  颜色: 255, 规格: 65535, 商品标签: 65535, 采购特征: 255, 库存同步: 64, 主仓位: 65535, 品牌: 255, 虚拟分类: 65535 }
export const inventoryColumns = ['商品编码', ...Object.keys(textLimits), ...integerFields, ...decimalFields, ...dateFields]
interface InventoryRow { columns: string[]; values: Array<string | null> }
export interface ParsedInventory { rows: InventoryRow[]; skippedRows: number; duplicateRows: number; readRows: number }
const text = (value: unknown) => value == null ? '' : String(value).trim()
const missing = (value: unknown) => ['', '-', '--', '—'].includes(text(value))
const quote = (field: string) => '`' + field + '`'

function identifier(value: unknown, format: string) {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) throw new UploadValidationError('商品编码数值不完整，请将编码列设置为文本后重新导出。')
  const result = typeof value === 'number' && /^0+$/.test(format) ? String(value).padStart(format.length, '0') : text(value)
  if (missing(result) || [...result].length > 255 || /[\x00-\x1f]/.test(result)) throw new UploadValidationError('商品编码不能为空、占位符或超过255个字符。')
  return result
}

function integer(value: unknown, field: string) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new UploadValidationError(`${field}必须是完整整数，大整数请设置为文本。`)
  const raw = text(value)
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.0+)?$/.test(raw)) throw new UploadValidationError(`${field}必须是整数。`)
  const number = BigInt(raw.replace(/,/g, '').replace(/\.0+$/, ''))
  if (number < -9223372036854775808n || number > 9223372036854775807n) throw new UploadValidationError(`${field}超出数据库整数范围。`)
  return number.toString()
}

function timestamp(value: unknown, format: string, date1904: boolean) {
  let raw = text(value)
  if (typeof value === 'number' && XLSX.SSF.is_date(format)) {
    const parts = XLSX.SSF.parse_date_code(value, { date1904 }) as { y: number; m: number; d: number; H: number; M: number; S: number; u?: number } | null
    if (!parts) throw new UploadValidationError('日期时间无效。')
    raw = `${parts.y}-${String(parts.m).padStart(2, '0')}-${String(parts.d).padStart(2, '0')} ${String(parts.H).padStart(2, '0')}:${String(parts.M).padStart(2, '0')}:${String(parts.S).padStart(2, '0')}.${String(Math.floor((parts.u ?? 0) * 1000 + 0.00001)).padStart(3, '0')}`
  }
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/.exec(raw)
  if (!match) throw new UploadValidationError('日期时间请使用 YYYY-MM-DD HH:mm:ss 格式。')
  const [, y, m, d, h = '0', minute = '0', second = '0', fraction = '0'] = match
  const normalized = `${y}-${m!.padStart(2, '0')}-${d!.padStart(2, '0')} ${h.padStart(2, '0')}:${minute.padStart(2, '0')}:${second.padStart(2, '0')}.${fraction.padEnd(3, '0')}`
  const date = new Date(normalized.replace(' ', 'T') + 'Z')
  if (Number(y) < 1900 || Number(y) > 2199 || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 23).replace('T', ' ') !== normalized) throw new UploadValidationError('日期时间不是有效的日历时间。')
  return normalized
}

export function parseInventoryFile(content: Buffer, filename: string): ParsedInventory {
  const source = readSpreadsheetTable(content, filename, ['商品编码'], { optionalHeaders: inventoryColumns.slice(1),
    aliases: { '安全库存天数下限（交货周期）': '安全库存天数下限(交货周期)' }, minimumMatches: 2, includeHeaders: true })
  const rows: InventoryRow[] = [], known = new Map<string, { signature: string; location: string }>()
  let duplicateRows = 0, skippedRows = source.skippedRows
  for (const row of source.rows) {
    if (['合计', '总计', '汇总'].includes(text(row.values[0]))) { skippedRows++; continue }
    try {
      const present = new Set(row.presentHeaders)
      const columns = inventoryColumns.filter(field => present.has(field))
      const values = columns.map((field): string | null => {
        const index = inventoryColumns.indexOf(field), value = row.values[index], format = row.numberFormats[index]!
        if (field === '商品编码') return identifier(value, format)
        if (missing(value)) return null
        if (integerFields.includes(field)) return integer(value, field)
        if (decimalFields.includes(field)) return decimalValue(value, field, 4)
        if (dateFields.includes(field)) return timestamp(value, format, source.date1904)
        const result = text(value), max = textLimits[field]!
        if (result.includes('\0') || [...result].length > max || max >= 65535 && Buffer.byteLength(result, 'utf8') > max) throw new UploadValidationError(`${field}文本过长或含无效字符。`)
        return result
      })
      const sku = values[0]!, signature = JSON.stringify([columns, values]), previous = known.get(sku)
      if (previous) {
        if (previous.signature !== signature) throw new UploadValidationError(`商品编码“${sku}”与${previous.location}存在不同记录，请保留一条汇总库存后重新上传。`)
        duplicateRows++; continue
      }
      known.set(sku, { signature, location: row.location }); rows.push({ columns, values })
    } catch (error) {
      if (error instanceof UploadValidationError) throw new UploadValidationError(`${row.location}：${error.message}`)
      throw error
    }
  }
  if (!rows.length) throw new UploadValidationError('表格没有可导入的商品库存记录。')
  return { rows, duplicateRows, skippedRows, readRows: source.rows.length + source.skippedRows }
}

export async function importInventory(parsed: ParsedInventory, onProgress?: (progress: ImportProgress) => void,
  control?: UploadImportControl, pool: Pick<typeof database, 'getConnection'> = database) {
  const connection = await pool.getConnection()
  const lock = 'inventory-upload:' + createHash('sha256').update(JSON.stringify([config.database.host, config.database.port, config.database.name])).digest('hex').slice(0, 47)
  let locked = false, destroyed = false, processed = 0, uploadedRows = 0, updatedRows = 0, duplicateRows = parsed.duplicateRows, stopped = false
  try {
    const [locks] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?,0) AS acquired', [lock])
    locked = Number(locks[0]?.acquired) === 1
    if (!locked) throw new UploadValidationError('已有库存文件正在导入，请完成后重试。')
    await connection.beginTransaction()
    try {
      const batches = await writeImportBatches(parsed.rows, async batch => {
        const groups = new Map<string, InventoryRow[]>()
        for (const row of batch) { const key = row.columns.join('|'); const group = groups.get(key) ?? []; group.push(row); groups.set(key, group) }
        for (const group of groups.values()) {
          const columns = group[0]!.columns
          const [before] = await connection.query<RowDataPacket[]>(`SELECT ${columns.map(field => `CAST(${quote(field)} AS CHAR) AS ${quote(field)}`).join(',')} FROM \`商品库存\` WHERE \`商品编码\` IN (?) FOR UPDATE`, [group.map(row => row.values[0])])
          const known = new Map(before.map(row => [String(row.商品编码), columns.map(field => row[field] as string | null)]))
          const changed = group.filter(row => {
            const old = known.get(row.values[0]!)
            if (!old) { uploadedRows++; return true }
            if (JSON.stringify(old) === JSON.stringify(row.values)) { duplicateRows++; return false }
            updatedRows++; return true
          })
          if (changed.length) await connection.query(`INSERT INTO \`商品库存\` (${columns.map(quote).join(',')}) VALUES ? ON DUPLICATE KEY UPDATE ${columns.slice(1).map(field => `${quote(field)}=VALUES(${quote(field)})`).join(',')}`, [changed.map(row => row.values)])
        }
        processed += batch.length
      }, onProgress, control?.shouldStop)
      stopped = control ? await control.shouldStop() : false
      if (processed) await appendInventoryProductStyles(connection)
      if (control) await control.finish(connection, processed, parsed.rows.length, stopped)
      if (uploadedRows + updatedRows > 0) await resetInventoryOrderOverrides(connection)
    await connection.commit()
      if (uploadedRows + updatedRows > 0) notifyInventoryImported()
      return { table: '商品库存' as const, rows: processed, readRows: parsed.readRows, uploadedRows, updatedRows, duplicateRows,
        skippedRows: parsed.skippedRows, batches, ...(stopped ? { stopped: true } : {}) }
    } catch (error) { await connection.rollback(); throw error }
  } finally {
    if (locked) { try { await connection.query('SELECT RELEASE_LOCK(?)', [lock]) } catch { connection.destroy(); destroyed = true } }
    if (!destroyed) connection.release()
  }
}
