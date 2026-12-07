import { createHash } from 'node:crypto'
import * as XLSX from 'xlsx'
import type { RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'
import { readSpreadsheetTable } from './spreadsheet-import.js'
import { writeImportBatches, type ImportProgress } from './import-batches.js'
import { ImportRows, type DuplicateGroup } from './import-duplicates.js'
import { UploadValidationError } from './uploads.js'
import type { UploadImportControl } from './upload-history.js'
import { resetInventoryOrderOverrides } from './inventory-order-lifecycle.js'
import { notifyInventoryImported } from './taobao-source-events.js'
import { config } from './config.js'

export const spuDetailHeaders = ['款号', '产品类目', '季节', '上新日期'] as const
export const spuDetailColumns = spuDetailHeaders
export interface SpuDetailRow { styleCode: string; productCategory: string | null; season: string | null; arrivalDate: string | null }
export interface ParsedSpuDetails { rows: SpuDetailRow[]; skippedRows: number; duplicates?: Array<DuplicateGroup<SpuDetailRow>>; duplicateRows?: number }
const text = (value: unknown) => value === null || value === undefined ? '' : String(value).trim()
function valueText(value: unknown, limit: number, field: string) {
  const result = text(value)
  if ([...result].length > limit || /[\u0000-\u001f\u007f]/.test(result)) throw new UploadValidationError(`${field}过长或含无效字符`)
  return result || null
}
function dateValue(value: unknown, format: string, date1904: boolean) {
  let raw = text(value)
  if (!raw) return null
  if (typeof value === 'number' && XLSX.SSF.is_date(format)) {
    const date = XLSX.SSF.parse_date_code(value, { date1904 })
    if (!date) throw new UploadValidationError('上新日期无效')
    raw = `${date.y}-${date.m}-${date.d}`
  }
  const match = /^(\d{4})(?:[-/.年](\d{1,2})[-/.月](\d{1,2})日?|(\d{2})(\d{2}))$/.exec(raw)
  if (!match) throw new UploadValidationError('上新日期请使用完整的年、月、日')
  const year = Number(match[1]), month = Number(match[2] ?? match[4]), day = Number(match[3] ?? match[5])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (year < 1900 || year > 2199 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new UploadValidationError('上新日期不是有效日期')
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}
export function parseSpuDetailsFile(content: Buffer, filename: string): ParsedSpuDetails {
  const source = readSpreadsheetTable(content, filename, ['款号'], { optionalHeaders: spuDetailHeaders.slice(1), aliases: { 款式编码: '款号', 品类: '产品类目', 核心季节: '季节', 上新时间: '上新日期' } })
  const records = new ImportRows<SpuDetailRow>()
  let index = 0
  for (const { values, numberFormats, location } of source.rows) {
    try {
      const value = values[0]
      if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) throw new UploadValidationError('款号数值不完整 请将款号列设为文本')
      const raw = typeof value === 'number' && /^0+$/.test(numberFormats[0] ?? '') ? String(value).padStart(numberFormats[0]!.length, '0') : text(value).replace(/^="([^"]+)"$/, '$1')
      const styleCode = valueText(raw, 255, '款号')
      if (!styleCode || ['-', '--', '—'].includes(styleCode)) throw new UploadValidationError('款号不能为空或占位符')
      const row: SpuDetailRow = { styleCode, productCategory: valueText(values[1], 255, '产品类目'), season: valueText(values[2], 64, '季节'), arrivalDate: dateValue(values[3], numberFormats[3] ?? '', source.date1904) }
      records.add([styleCode], { id: `r${index++}`, location, row, values: [styleCode, row.productCategory, row.season, row.arrivalDate] })
    } catch (error) {
      if (error instanceof UploadValidationError) throw new UploadValidationError(`${location} ${error.message}`)
      throw error
    }
  }
  return { ...records.result(), skippedRows: source.skippedRows }
}

export async function importSpuDetails(parsed: ParsedSpuDetails, onProgress?: (progress: ImportProgress) => void, control?: UploadImportControl) {
  if (!parsed.rows.length && !control) return { table: 'SPU明细' as const, rows: 0, skippedRows: parsed.skippedRows, batches: 0 }
  const connection = await database.getConnection()
  const lock = 'spu-details-import:' + createHash('sha256').update(JSON.stringify([config.database.host, config.database.port, config.database.name])).digest('hex').slice(0, 36)
  let locked = false, destroyed = false
  try {
    const [locks] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?,0) acquired', [lock])
    if (Number(locks[0]?.acquired) !== 1) throw new UploadValidationError('SPU明细正在导入 请稍后重试')
    locked = true
    await connection.beginTransaction()
    try {
      let uploadedRows = 0, updatedRows = 0, duplicateRows = parsed.duplicateRows ?? 0, processed = 0
      const batches = await writeImportBatches(parsed.rows, async rows => {
        for (const row of rows) if (!row.styleCode || Object.keys(row).some(key => !['styleCode', 'productCategory', 'season', 'arrivalDate'].includes(key))) throw new UploadValidationError('SPU明细仅支持款号、产品类目、季节、上新日期')
        const [before] = await connection.query<RowDataPacket[]>('SELECT `款号` AS styleCode,`产品类目` AS category,`季节` AS season,CAST(`上新日期` AS CHAR) AS arrival FROM `SPU明细` WHERE BINARY `款号` IN (?) FOR UPDATE', [rows.map(row => row.styleCode)])
        const known = new Map(before.map(row => [String(row.styleCode), row]))
        const changed = rows.filter(row => {
          const old = known.get(row.styleCode)
          if (!old) { uploadedRows++; return true }
          if (old.category === (row.productCategory ?? old.category) && old.season === (row.season ?? old.season) && old.arrival === (row.arrivalDate ?? old.arrival)) { duplicateRows++; return false }
          updatedRows++; return true
        })
        if (changed.length) await connection.query('INSERT INTO `SPU明细` (`款号`,`产品类目`,`季节`,`上新日期`) VALUES ? ON DUPLICATE KEY UPDATE `产品类目`=COALESCE(VALUES(`产品类目`),`产品类目`),`季节`=COALESCE(VALUES(`季节`),`季节`),`上新日期`=COALESCE(VALUES(`上新日期`),`上新日期`)', [changed.map(row => [row.styleCode, row.productCategory, row.season, row.arrivalDate])])
        processed += rows.length
      }, onProgress, control?.shouldStop)
      const stopped = control ? await control.shouldStop() : false
      if (control) await control.finish(connection, processed, parsed.rows.length, stopped)
      if (uploadedRows + updatedRows > 0) await resetInventoryOrderOverrides(connection)
      await connection.commit()
      if (uploadedRows + updatedRows > 0) notifyInventoryImported()
      const reviewRows = parsed.duplicates?.reduce((sum, group) => sum + group.candidates.length, 0) ?? 0
      return { table: 'SPU明细' as const, rows: processed, readRows: processed + (parsed.duplicateRows ?? 0) + reviewRows + parsed.skippedRows, uploadedRows, updatedRows, duplicateRows, skippedRows: parsed.skippedRows, batches, ...(stopped ? { stopped: true } : {}) }
    } catch (error) { await connection.rollback(); throw error }
  } finally {
    if (locked) { try { await connection.query('SELECT RELEASE_LOCK(?)', [lock]) } catch { connection.destroy(); destroyed = true } }
    if (!destroyed) connection.release()
  }
}
