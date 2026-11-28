import { database } from './db.js'
import { notifyOperationsImported, notifyTaobaoSourceChanged } from './taobao-source-events.js'
import { enqueueOperationsDiagnosis } from './taobao-diagnosis-store.js'
import { acquireDiagnosisLock, releaseDiagnosisLock } from './taobao-diagnosis-journal.js'
import { dateValue, decimalValue, countValue, isExcelPercentage } from './promotion-import.js'
import { readSpreadsheetTable } from './spreadsheet-import.js'
import { UploadValidationError } from './uploads.js'
import { writeImportBatches, type ImportProgress } from './import-batches.js'
import { ImportRows } from './import-duplicates.js'
import { auditOperations, operationSnapshots, operationsKey, type UploadImportControl } from './upload-history.js'

export const operationsHeaders = [
  '统计日期', '商品ID', '商品名称', '货号', '商品状态', '商品访客数', '商品浏览量', '商品收藏人数',
  '商品加购件数', '商品加购人数', '下单买家数', '下单件数', '下单金额', '下单转化率', '支付买家数',
  '支付件数', '支付金额', '商品支付转化率', '支付新买家数', '支付老买家数', '老买家支付金额',
  '访客平均价值', '成功退款金额', '年累计支付金额', '月累计支付金额', '月累计支付件数',
] as const
export const operationsColumns = operationsHeaders

type OperationsRow = Array<string | null>
export interface ParsedOperations {
  rows: OperationsRow[]
  skippedRows: number
  duplicateRows?: number
}

const countColumns = new Set([
  '商品访客数', '商品浏览量', '商品收藏人数', '商品加购件数', '商品加购人数', '下单买家数',
  '下单件数', '支付买家数', '支付件数', '支付新买家数', '支付老买家数', '月累计支付件数',
])
const percentColumns = new Set(['下单转化率', '商品支付转化率'])
const scales: Record<string, number> = {
  下单金额: 2, 支付金额: 2, 老买家支付金额: 2, 访客平均价值: 4,
  成功退款金额: 2, 年累计支付金额: 2, 月累计支付金额: 2,
}
const text = (value: unknown) => value == null ? '' : String(value).trim()
const missing = (value: unknown) => ['', '-', '--', '—'].includes(text(value))

function textColumn(value: unknown, field: string, max: number): string | null {
  const result = text(value)
  if (!result) return null
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) {
    throw new UploadValidationError(`${field}数值不完整，请将该列设为文本后重新导出。`)
  }
  if ([...result].length > max) throw new UploadValidationError(`${field}不能超过 ${max} 个字符。`)
  return result
}

export function parseOperationsFile(content: Buffer, filename: string): ParsedOperations {
  const source = readSpreadsheetTable(content, filename, operationsHeaders)
  const records = new ImportRows<OperationsRow>('keep-identical')
  let skippedRows = source.skippedRows
  let index = 0
  for (const { values, numberFormats, location } of source.rows) {
    if (!text(values[3]) || text(values[3]) === '-') { skippedRows++; continue }
    try {
      const row = operationsHeaders.map((field, column): string | null => {
        const value = values[column]
        if (field === '统计日期') return dateValue(value, numberFormats[column]!, source.date1904)
        if (field === '商品ID') {
          const id = textColumn(value, field, 128)
          if (!id) throw new UploadValidationError('商品ID不能为空。')
          if (/^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(id)) throw new UploadValidationError('商品ID不能使用科学计数法，请改为文本后重新导出。')
          return id
        }
        if (field === '商品名称') return textColumn(value, field, 512)
        if (field === '货号') return textColumn(value, field, 65535)
        if (field === '商品状态') return textColumn(value, field, 128)
        if (missing(value)) return null
        if (countColumns.has(field)) return countValue(value, field)
        if (percentColumns.has(field)) {
          const sourceValue = text(value)
          const explicit = /[%％]$/.test(sourceValue)
          const numericPercent = !explicit && typeof value === 'number' && isExcelPercentage(numberFormats[column]!)
          return decimalValue(explicit ? sourceValue.slice(0, -1).trim() : value, field, 8, numericPercent ? 0 : 2)
        }
        const scale = scales[field]
        if (scale === undefined) throw new UploadValidationError(`未配置字段“${field}”的数据类型。`)
        return decimalValue(value, field, scale)
      })
      records.add(row.map((value) => value ?? ''), { id: `r${index++}`, location, row, values: row })
    } catch (error) {
      if (error instanceof UploadValidationError) throw new UploadValidationError(`${location}：${error.message}`)
      throw error
    }
  }
  return { ...records.result(), skippedRows }
}

export async function importOperations(parsed: ParsedOperations, onProgress?: (progress: ImportProgress) => void, control?: UploadImportControl) {
  if (!parsed.rows.length && !control) return { table: '运营主表' as const, rows: 0, skippedRows: parsed.skippedRows, batches: 0 }
  const connection = await database.getConnection()
  const quote = (column: string) => '`' + column + '`'
  const sql = "INSERT INTO `运营主表` (" + operationsColumns.map(quote).join(', ') + ') VALUES ? ON DUPLICATE KEY UPDATE ' + operationsColumns.slice(2).map((column) => `${quote(column)} = VALUES(${quote(column)})`).join(', ')
  let batches = 0, processed = 0, uploadedRows = 0, updatedRows = 0, duplicateRows = parsed.duplicateRows ?? 0, stopped = false
  let locked = false
  try {
    locked = await acquireDiagnosisLock(connection)
    if (!locked) throw new Error('诊断数据正在处理，请稍后重新上传。')
    await connection.beginTransaction()
    batches = await writeImportBatches(parsed.rows, async (rows) => {
      const before = await operationSnapshots(connection, rows)
      await connection.query(sql, [rows])
      if (control && before) await auditOperations(connection, control, rows, before)
      const after = await operationSnapshots(connection, rows)
      for (const row of rows) {
        const key = operationsKey(row)
        const previous = before?.get(key)
        const current = after.get(key)
        if (!previous) uploadedRows++
        else if (current && JSON.stringify(previous.values) === JSON.stringify(current.values)) duplicateRows++
        else updatedRows++
      }
      processed += rows.length
    }, onProgress, control?.shouldStop)
    stopped = control ? await control.shouldStop() : false
    if (control) await control.finish(connection, processed, parsed.rows.length, stopped)
    if (uploadedRows + updatedRows > 0) await enqueueOperationsDiagnosis(connection, control?.id)
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally { if (locked) await releaseDiagnosisLock(connection).catch(() => {}); connection.release() }
  if (uploadedRows + updatedRows > 0) { notifyTaobaoSourceChanged(); notifyOperationsImported() }
  return { table: '运营主表' as const, rows: processed, readRows: processed + duplicateRows + parsed.skippedRows, uploadedRows, updatedRows, duplicateRows, skippedRows: parsed.skippedRows, batches, ...(stopped ? { stopped: true } : {}) }
}
