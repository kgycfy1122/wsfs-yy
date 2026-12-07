import { extname } from 'node:path'
import * as XLSX from 'xlsx'
import { UploadValidationError } from './uploads.js'

export interface SpreadsheetRow {
  values: unknown[]
  numberFormats: string[]
  location: string
  presentHeaders?: string[]
}

const textValue = (value: unknown): string => value == null ? '' : String(value).trim()
const headerValue = (value: unknown): string => textValue(value).replace(/[\s\uFEFF\u200B]+/g, '')

function readCsvText(content: Buffer): string {
  if (content[0] === 0xff && content[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(content)
  if (content[0] === 0xfe && content[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(content)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(content)
  } catch {
    return new TextDecoder('gb18030', { fatal: true }).decode(content)
  }
}

interface HeaderOptions {
  optionalHeaders?: readonly string[]
  aliases?: Record<string, string>
  minimumMatches?: number
  maxRows?: number
  includeHeaders?: boolean
}

export function readSpreadsheetTable(content: Buffer, filename: string, requiredHeaders: readonly string[], options: HeaderOptions = {}) {
  const columns = [...requiredHeaders, ...(options.optionalHeaders ?? [])]
  const canonical = (value: unknown) => {
    const header = headerValue(value)
    return options.aliases && Object.hasOwn(options.aliases, header) ? options.aliases[header]! : header
  }
  let workbook: XLSX.WorkBook
  try {
    const csv = extname(filename).toLowerCase() === '.csv'
    workbook = XLSX.read(csv ? readCsvText(content) : content, {
      type: csv ? 'string' : 'buffer', raw: true, cellNF: true,
    })
  } catch {
    throw new UploadValidationError('无法读取表格，请确认文件未加密且格式正确。')
  }
  const rows: SpreadsheetRow[] = []
  let skippedRows = 0
  let foundHeader = false
  let bestHeaders: string[] = []
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet?.['!ref']) continue
    const range = XLSX.utils.decode_range(sheet['!ref'])
    let headerRow = -1
    let positions: number[] = []
    for (let r = range.s.r; r <= Math.min(range.e.r, range.s.r + 49); r++) {
      const headers: string[] = []
      for (let c = range.s.c; c <= range.e.c; c++) headers[c] = canonical(sheet[XLSX.utils.encode_cell({ r, c })]?.v)
      const matched = columns.filter((header) => headers.includes(header))
      if (matched.length > bestHeaders.length) bestHeaders = matched
      if (!requiredHeaders.every(header => headers.includes(header)) || matched.length < (options.minimumMatches ?? requiredHeaders.length)) continue
      if (matched.some((header) => headers.indexOf(header) !== headers.lastIndexOf(header))) {
        throw new UploadValidationError(`工作表“${sheetName}”存在重复的必需字段名。`)
      }
      positions = columns.map((header) => headers.indexOf(header))
      headerRow = r
      break
    }
    if (headerRow < 0) continue
    foundHeader = true
    for (let r = headerRow + 1; r <= range.e.r; r++) {
      const location = `工作表“${sheetName}”第 ${r + 1} 行`
      try {
        const cells = positions.map((c) => c < 0 ? undefined : sheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined)
        for (const cell of cells) {
          if (cell?.t === 'e') throw new UploadValidationError('单元格包含 Excel 错误值，请修正后重新上传。')
          if (cell?.f && cell.v == null) throw new UploadValidationError('单元格公式尚未计算，请在 Excel 中计算并保存后重新上传。')
        }
        const values = cells.map((cell) => cell?.v ?? null)
        if (values.every((value) => !textValue(value))) { skippedRows++; continue }
        const numberFormats = cells.map((cell) => typeof cell?.z === 'number'
          ? String(XLSX.SSF.get_table()[cell.z] || 'General') : cell?.z || 'General')
        rows.push({ values, numberFormats, location, ...(options.includeHeaders ? { presentHeaders: columns.filter((_header, index) => positions[index]! >= 0) } : {}) })
        if (options.maxRows && rows.length > options.maxRows) throw new UploadValidationError(`每次最多导入${options.maxRows}行 请拆分文件后重试`)
      } catch (error) {
        if (error instanceof UploadValidationError) throw new UploadValidationError(`${location}：${error.message}`)
        throw error
      }
    }
  }
  if (!foundHeader) {
    if (!requiredHeaders.length) throw new UploadValidationError('未识别到规划表头 请包含上新时间、核心季节、品类、营销重点、备注等至少两列')
    const missing = requiredHeaders.filter((header) => !bestHeaders.includes(header))
    if (!missing.length) throw new UploadValidationError('未找到足够的可识别字段，请检查表头。')
    throw new UploadValidationError(`未找到完整表头，缺少字段：${missing.join('、')}。`)
  }
  if (!rows.length) throw new UploadValidationError('表格没有可导入的记录。')
  return { rows, skippedRows, date1904: workbook.Workbook?.WBProps?.date1904 === true }
}
