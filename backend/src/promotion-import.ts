import { resetInventoryOrderOverrides } from './inventory-order-lifecycle.js'
import * as XLSX from 'xlsx'
import { database } from './db.js'
import { notifyTaobaoSourceChanged } from './taobao-source-events.js'
import { readSpreadsheetTable } from './spreadsheet-import.js'
import { UploadValidationError } from './uploads.js'
import { writeImportBatches, type ImportProgress } from './import-batches.js'
import type { DuplicateGroup } from './import-duplicates.js'
import type { UploadImportControl } from './upload-history.js'
import { promotionRecords } from './import-records.js'

export const promotionHeaders = [
  '日期', '场景名字', '计划名字', '主体ID', '花费', '平均点击花费', '加购成本', '投入产出比',
  '加购率', '总购物车数', '直接购物车数', '点击率', '点击量', '点击转化率', '总成交笔数',
  '直接成交笔数', '总成交金额', '成交新客占比', '成交新客数', '成交人数', '展现量', '直接成交金额',
] as const
export const promotionColumns = promotionHeaders.map((header) => header === '主体ID' ? '商品ID' : header)
export const promotionBusinessKey = (row: Array<string | null>) => JSON.stringify([row[3], row[0], row[1], row[2], row[4]])
export interface ParsedPromotion {
  rows: Array<Array<string | null>>
  skippedRows: number
  duplicates?: Array<DuplicateGroup<Array<string | null>>>
  duplicateRows?: number
}

const percentageColumns = new Set(['加购率', '点击率', '点击转化率', '成交新客占比'])
const currencyColumns = new Set(['花费', '平均点击花费', '加购成本', '总成交金额', '直接成交金额', '下单金额', '支付金额', '老买家支付金额', '访客平均价值', '成功退款金额', '年累计支付金额', '月累计支付金额'])
const decimalScales: Record<string, number> = {
  花费: 2, 平均点击花费: 4, 加购成本: 4, 投入产出比: 6, 总成交金额: 2, 直接成交金额: 2,
}
const textValue = (value: unknown) => value == null ? '' : String(value).trim()
const isMissingMetric = (value: unknown) => ['', '-', '--', '—'].includes(textValue(value))

function numericParts(value: unknown, field: string, currency = false) {
  if (typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)) {
    throw new UploadValidationError(`${field}数值不完整，请将大数值设为文本后重新导出。`)
  }
  let text = textValue(value)
  if (currency) text = text.replace(/^([+-]?)\s*[¥￥]\s*/, '$1')
  text = text.replace(/^([+-]?)\./, (_match, sign: string) => sign + '0.')
  const match = /^([+-]?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text)
  if (text.length > 1024 || !match || Math.abs(Number(match[4] || 0)) > 1000) {
    throw new UploadValidationError(`${field}不是有效数值，请检查数值及千分位格式。`)
  }
  const fraction = match[3] || ''
  const digits = (match[2]!.replace(/,/g, '') + fraction).replace(/^0+(?=\d)/, '')
  return { negative: match[1] === '-', coefficient: BigInt(digits), exponent: Number(match[4] || 0) - fraction.length }
}

export function decimalValue(value: unknown, field: string, scale: number, dividePower = 0): string {
  const number = numericParts(value, field, currencyColumns.has(field))
  const shift = number.exponent + scale - dividePower
  let scaled: bigint
  if (shift >= 0) {
    if (number.coefficient !== 0n && number.coefficient.toString().length + shift > 18) {
      throw new UploadValidationError(`${field}超出数据库数值范围。`)
    }
    scaled = number.coefficient * 10n ** BigInt(shift)
  } else {
    const divisor = 10n ** BigInt(-shift)
    scaled = number.coefficient / divisor
    if (number.coefficient % divisor * 2n >= divisor) scaled += 1n
  }
  if (scaled > 999999999999999999n) throw new UploadValidationError(`${field}超出数据库数值范围。`)
  const sign = number.negative && scaled !== 0n ? '-' : ''
  const text = scaled.toString().padStart(scale + 1, '0')
  return sign + text.slice(0, -scale) + '.' + text.slice(-scale)
}

export function countValue(value: unknown, field: string): string {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    throw new UploadValidationError(`${field}必须是完整整数，大整数请使用文本格式。`)
  }
  const number = numericParts(value, field)
  let count: bigint
  if (number.exponent >= 0) {
    if (number.coefficient !== 0n && number.coefficient.toString().length + number.exponent > 20) {
      throw new UploadValidationError(`${field}超出数据库整数范围。`)
    }
    count = number.coefficient * 10n ** BigInt(number.exponent)
  } else {
    const divisor = 10n ** BigInt(-number.exponent)
    if (number.coefficient % divisor !== 0n) throw new UploadValidationError(`${field}必须是非负整数。`)
    count = number.coefficient / divisor
  }
  if ((number.negative && count !== 0n) || count > 18446744073709551615n) {
    throw new UploadValidationError(`${field}必须是数据库范围内的非负整数。`)
  }
  return String(count)
}

function subjectIdValue(value: unknown): string {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) {
    throw new UploadValidationError('主体ID数值不完整，请使用完整的数字文本。')
  }
  const id = textValue(value).replace(/^="(\d+)"$/, '$1').replace(/^'(\d+)$/, '$1')
  if (!/^\d{1,128}$/.test(id) || /^0+$/.test(id)) {
    throw new UploadValidationError('主体ID必须是完整数字，不能留空或使用科学计数法。')
  }
  return id
}

function calendarDate(year: number, month: number, day: number): string {
  const date = new Date(Date.UTC(year, month - 1, day))
  if (year < 1900 || year > 2199 || date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) {
    throw new UploadValidationError('日期不是有效的年月日。')
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function dateValue(value: unknown, format: string, date1904: boolean): string {
  if (typeof value === 'number' && XLSX.SSF.is_date(format)) {
    const parsed = XLSX.SSF.parse_date_code(value, { date1904 }) as { y: number, m: number, d: number } | null
    if (!parsed) throw new UploadValidationError('日期不是有效的 Excel 日期。')
    return calendarDate(parsed.y, parsed.m, parsed.d)
  }
  const text = textValue(value)
  const match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T]00:00:00(?:\.0+)?)?$/.exec(text)
    || /^(\d{4})(\d{2})(\d{2})$/.exec(text)
  if (!match) throw new UploadValidationError('日期必须是完整年月日或 Excel 日期格式，不能留空。')
  return calendarDate(Number(match[1]), Number(match[2]), Number(match[3]))
}

function keyText(value: unknown, field: string): string {
  const text = textValue(value)
  if (!text || [...text].length > 255) throw new UploadValidationError(`${field}必须填写，且不能超过 255 个字符。`)
  return text
}

export function isExcelPercentage(format: string): boolean {
  return format.replace(/"(?:[^"]|"")*"|\\.|_.|\*./g, '').includes('%')
}

export function parsePromotionFile(content: Buffer, filename: string): ParsedPromotion {
  const source = readSpreadsheetTable(content, filename, promotionHeaders)
  const rows: Array<Array<string | null>> = []
  for (const { values, numberFormats, location } of source.rows) {
    try {
      const row = promotionHeaders.map((field, index): string | null => {
        const value = values[index]
        if (field === '日期') return dateValue(value, numberFormats[index]!, source.date1904)
        if (field === '主体ID') return subjectIdValue(value)
        if (field === '场景名字' || field === '计划名字') return keyText(value, field)
        if (isMissingMetric(value)) return null
        if (percentageColumns.has(field)) {
          const text = textValue(value)
          const explicitPercent = /[%％]$/.test(text)
          // Excel percentage cells already contain the stored ratio.
          const dividePower = !explicitPercent && typeof value === 'number' && isExcelPercentage(numberFormats[index]!) ? 0 : 2
          return decimalValue(explicitPercent ? text.slice(0, -1).trim() : value, field, 8, dividePower)
        }
        const scale = decimalScales[field]
        return scale === undefined ? countValue(value, field) : decimalValue(value, field, scale)
      })
      // Preserve order, including A/B/A repeats: the final uploaded row must win.
      rows.push(row)
    } catch (error) {
      if (error instanceof UploadValidationError) throw new UploadValidationError(`${location}：${error.message}`)
      throw error
    }
  }
  return { rows, duplicates: [], skippedRows: source.skippedRows }
}

export async function importPromotion(parsed: ParsedPromotion, onProgress?: (progress: ImportProgress) => void, control?: UploadImportControl) {
  if (!parsed.rows.length && !control) return { table: '推广数据' as const, rows: 0, skippedRows: parsed.skippedRows, batches: 0 }
  const connection = await database.getConnection()
  const quote = (column: string) => '`' + column + '`'
  const sql = `INSERT INTO \`推广数据\` (${promotionColumns.map(quote).join(', ')}) VALUES ? ON DUPLICATE KEY UPDATE `
    + promotionColumns.slice(5).map(column => `${quote(column)}=VALUES(${quote(column)})`).join(', ')
  let batches = 0, processed = 0, uploadedRows = 0, updatedRows = 0, duplicateRows = parsed.duplicateRows ?? 0, stopped = false
  let locked = false
  try {
    const [locks] = await connection.query<import('mysql2/promise').RowDataPacket[]>("SELECT GET_LOCK(CONCAT('promotion-import:', LEFT(SHA2(DATABASE(),256),32)),30) AS acquired")
    locked = Number(locks[0]?.acquired) === 1
    if (!locked) throw new UploadValidationError('推广数据正在导入或维护，请稍后重试。')
    await connection.beginTransaction()
    batches = await writeImportBatches(parsed.rows, async (rows) => {
      const existing = await promotionRecords(connection, rows)
      const existingRows = new Map(existing.map(row => [promotionBusinessKey(row), JSON.stringify(row)]))
      for (const row of rows) {
        const key = promotionBusinessKey(row), value = JSON.stringify(row)
        if (existingRows.get(key) === value) duplicateRows++
        else if (existingRows.has(key)) updatedRows++
        else uploadedRows++
        existingRows.set(key, value)
      }
      await connection.query(sql, [rows])
      processed += rows.length
    }, onProgress, control?.shouldStop)
    stopped = control ? await control.shouldStop() : false
    if (control) await control.finish(connection, processed, parsed.rows.length, stopped)
    if (uploadedRows + updatedRows > 0) await resetInventoryOrderOverrides(connection)
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    if (locked) await connection.query("SELECT RELEASE_LOCK(CONCAT('promotion-import:', LEFT(SHA2(DATABASE(),256),32)))").catch(() => {})
    connection.release()
  }
  if (uploadedRows + updatedRows > 0) notifyTaobaoSourceChanged()
  return { table: '推广数据' as const, rows: processed, readRows: processed + (parsed.duplicateRows ?? 0) + parsed.skippedRows, uploadedRows, updatedRows, duplicateRows, skippedRows: parsed.skippedRows, batches, ...(stopped ? { stopped: true } : {}) }
}
