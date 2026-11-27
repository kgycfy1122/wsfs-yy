import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { RowDataPacket } from 'mysql2'
import { database } from './db.js'

interface BaseField {
  id: string
  name: string
  type: string
}

interface BaseEnvelope<T> {
  ok: boolean
  data: T
}

interface TableMetadata {
  fields: BaseField[]
}

interface RecordPage {
  data: unknown[][]
  field_id_list: string[]
  record_id_list: string[]
  has_more: boolean
}

interface CountRow extends RowDataPacket {
  total: number
}

const baseToken = process.env.LARK_BASE_TOKEN?.trim()
if (!baseToken) throw new Error('LARK_BASE_TOKEN must be set in the repository root .env file.')
if (!/^[A-Za-z0-9_-]+$/.test(baseToken)) throw new Error('LARK_BASE_TOKEN contains unsupported characters.')

const tableSpecs = [
  { sourceId: 'tblkaJgUIVPt3YZW', sourceName: '运营表', targetName: '运营表' },
  { sourceId: 'tbl17R8ATN5fhLvf', sourceName: '淘宝运营数据', targetName: '淘宝运营数据表' },
] as const
const pageSize = 200
const insertBatchSize = 100
const executeFile = promisify(execFile)
const quoteIdentifier = (identifier: string) => String.fromCharCode(96) + identifier.split(String.fromCharCode(96)).join(String.fromCharCode(96) + String.fromCharCode(96)) + String.fromCharCode(96)

function quotePowerShell(value: string): string {
  return "'" + value.replace(/'/g, "''") + "'"
}

async function executeBase(args: string[]): Promise<string> {
  const cliPath = process.env.LARK_CLI_PATH?.trim() || 'lark-cli'
  if (process.platform !== 'win32') {
    const { stdout } = await executeFile(cliPath, args, {
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
      timeout: 180_000,
      windowsHide: true,
    })
    return String(stdout)
  }

  const command = '& ' + [cliPath, ...args].map(quotePowerShell).join(' ') + '; exit $LASTEXITCODE'
  const options = {
    encoding: 'utf8' as const,
    maxBuffer: 128 * 1024 * 1024,
    timeout: 180_000,
    windowsHide: true,
  }
  try {
    const { stdout } = await executeFile(process.env.POWERSHELL_PATH?.trim() || 'pwsh', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command,
    ], options)
    return String(stdout)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || process.env.POWERSHELL_PATH) throw error
    const { stdout } = await executeFile('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command,
    ], options)
    return String(stdout)
  }
}

async function baseJson<T>(args: string[]): Promise<T> {
  const output = await executeBase([...args, '--as', 'user', '--format', 'json'])
  const envelope = JSON.parse(output) as BaseEnvelope<T>
  if (!envelope.ok) throw new Error('Lark Base returned an unsuccessful response.')
  return envelope.data
}

async function getFields(sourceId: string): Promise<BaseField[]> {
  const metadata = await baseJson<TableMetadata>([
    'base', '+table-get', '--base-token', baseToken!, '--table-id', sourceId,
  ])
  const byId = new Map<string, BaseField>()
  for (const field of metadata.fields) {
    if (!field.id || !field.name) throw new Error('A source field is missing its ID or name.')
    const existing = byId.get(field.id)
    if (existing && existing.name !== field.name) {
      throw new Error('Field ' + field.id + ' has conflicting source names.')
    }
    byId.set(field.id, field)
  }
  const fields = [...byId.values()]
  const productIdField = byId.get('fld5grCO1I')
  if (!productIdField) throw new Error('The 商品ID field ID was not returned for source table ' + sourceId + '.')
  productIdField.name = '商品ID'
  const names = fields.map((field) => field.name)
  if (new Set(names).size !== names.length) throw new Error('Source field names are not unique in ' + sourceId + '.')
  return fields
}

function storedValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

async function rowCount(table: string): Promise<number> {
  const [rows] = await database.query<CountRow[]>(
    'SELECT COUNT(*) AS total FROM ' + quoteIdentifier(table),
  )
  return Number(rows[0]?.total ?? 0)
}

async function ensureTableSchema(table: string, fields: BaseField[]): Promise<void> {
  const [rows] = await database.execute<Array<RowDataPacket & { COLUMN_NAME: string }>>(
    'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
    [table],
  )
  const actual = new Set(rows.map((row) => row.COLUMN_NAME))
  for (const field of fields) {
    if (actual.has(field.name)) continue
    if (field.name === '商品ID') throw new Error('The primary 商品ID column is missing from ' + table + '.')
    await database.query('ALTER TABLE ' + quoteIdentifier(table) + ' ADD COLUMN ' + quoteIdentifier(field.name) + ' LONGTEXT NULL')
  }
}

async function insertRows(
  table: string,
  fields: BaseField[],
  rows: Array<Array<string | null>>,
): Promise<void> {
  if (!rows.length) return
  const columns = ['_base_record_id', ...fields.map((field) => field.name)]
  const columnSql = columns.map(quoteIdentifier).join(', ')
  await database.query(
    'INSERT INTO ' + quoteIdentifier(table) + ' (' + columnSql + ') VALUES ?',
    [rows],
  )
}

async function importTable(
  spec: (typeof tableSpecs)[number],
  fields: BaseField[],
): Promise<number> {
  const stagingName = spec.targetName + '__staging'
  await database.query('DROP TABLE IF EXISTS ' + quoteIdentifier(stagingName))
  await database.query(
    'CREATE TABLE ' + quoteIdentifier(stagingName) + ' LIKE ' + quoteIdentifier(spec.targetName),
  )

  const fieldChunks: BaseField[][] = []
  for (let index = 0; index < fields.length; index += 50) fieldChunks.push(fields.slice(index, index + 50))
  const fieldIndexById = new Map(fields.map((field, index) => [field.id, index]))
  const productIdIndex = fields.findIndex((field) => field.name === '商品ID')
  let offset = 0
  let pageNumber = 0
  let importedCount = 0
  let hasMore = true
  let batch: Array<Array<string | null>> = []

  while (hasMore) {
    let pageRecordIds: string[] | null = null
    let pageHasMore: boolean | null = null
    let mergedRows: unknown[][] = []

    for (const chunk of fieldChunks) {
      const args = [
        'base', '+record-list', '--base-token', baseToken!, '--table-id', spec.sourceId,
        '--limit', String(pageSize), '--offset', String(offset),
      ]
      for (const field of chunk) args.push('--field-id', field.id)
      const page = await baseJson<RecordPage>(args)
      if (page.record_id_list.length !== page.data.length) {
        throw new Error(spec.sourceName + ' returned a record ID count that does not match its data.')
      }
      if (pageRecordIds === null) {
        pageRecordIds = [...page.record_id_list]
        pageHasMore = page.has_more
        mergedRows = page.data.map(() => new Array<unknown>(fields.length))
      } else if (
        page.record_id_list.length !== pageRecordIds.length ||
        page.record_id_list.some((recordId, index) => recordId !== pageRecordIds![index]) ||
        page.has_more !== pageHasMore
      ) {
        throw new Error(spec.sourceName + ' changed record order between field batches at offset ' + offset + '.')
      }

      const sourceIndexById = new Map(page.field_id_list.map((fieldId, index) => [fieldId, index]))
      for (const field of chunk) {
        if (!sourceIndexById.has(field.id) || !fieldIndexById.has(field.id)) {
          throw new Error(spec.sourceName + ' omitted requested field ' + field.id + '.')
        }
      }
      for (let rowIndex = 0; rowIndex < page.data.length; rowIndex += 1) {
        const sourceRow = page.data[rowIndex]!
        if (sourceRow.length !== page.field_id_list.length) {
          throw new Error(spec.sourceName + ' returned a row with a mismatched field count.')
        }
        for (const field of chunk) {
          const sourceIndex = sourceIndexById.get(field.id)!
          const targetIndex = fieldIndexById.get(field.id)!
          mergedRows[rowIndex]![targetIndex] = sourceRow[sourceIndex]
        }
      }
    }

    if (pageRecordIds === null || pageHasMore === null) {
      throw new Error(spec.sourceName + ' returned no field batches.')
    }
    if (mergedRows.length === 0 && pageHasMore) {
      throw new Error(spec.sourceName + ' returned an empty page while more records remain.')
    }

    for (let rowIndex = 0; rowIndex < mergedRows.length; rowIndex += 1) {
      const sourceRow = mergedRows[rowIndex]!
      const recordId = pageRecordIds[rowIndex]
      if (!recordId) throw new Error(spec.sourceName + ' returned a record without a record ID.')
      const values = sourceRow.map(storedValue)
      if (!values[productIdIndex]?.trim()) {
        throw new Error(spec.sourceName + ' contains an empty 商品ID at offset ' + (offset + rowIndex) + '.')
      }
      batch.push([recordId, ...values])
      if (batch.length >= insertBatchSize) {
        await insertRows(stagingName, fields, batch)
        importedCount += batch.length
        batch = []
      }
    }

    pageNumber += 1
    offset += mergedRows.length
    hasMore = pageHasMore
    console.log(spec.sourceName + ': read page ' + pageNumber + ', ' + offset.toLocaleString('en-US') + ' rows')
  }

  await insertRows(stagingName, fields, batch)
  importedCount += batch.length

  const stagedCount = await rowCount(stagingName)
  if (stagedCount !== importedCount || importedCount === 0) {
    throw new Error(spec.sourceName + ' import count mismatch: read ' + importedCount + ', stored ' + stagedCount + '.')
  }
  console.log(spec.targetName + ': ' + stagedCount.toLocaleString('en-US') + ' rows staged and verified')
  return stagedCount
}

async function main(): Promise<void> {
  const schemas = await Promise.all(tableSpecs.map((spec) => getFields(spec.sourceId)))
  for (let index = 0; index < tableSpecs.length; index += 1) {
    await ensureTableSchema(tableSpecs[index]!.targetName, schemas[index]!)
  }
  const counts: number[] = []
  try {
    for (let index = 0; index < tableSpecs.length; index += 1) {
      counts.push(await importTable(tableSpecs[index]!, schemas[index]!))
    }

    const suffix = Date.now().toString()
    const previousNames = tableSpecs.map((spec) => spec.targetName + '__previous_' + suffix)
    const renameParts = tableSpecs.flatMap((spec, index) => [
      quoteIdentifier(spec.targetName) + ' TO ' + quoteIdentifier(previousNames[index]!),
      quoteIdentifier(spec.targetName + '__staging') + ' TO ' + quoteIdentifier(spec.targetName),
    ])
    await database.query('RENAME TABLE ' + renameParts.join(', '))

    for (let index = 0; index < tableSpecs.length; index += 1) {
      const actualCount = await rowCount(tableSpecs[index]!.targetName)
      if (actualCount !== counts[index]) {
        throw new Error(tableSpecs[index]!.targetName + ' swap count mismatch: expected ' + counts[index] + ', got ' + actualCount + '.')
      }
      console.log(tableSpecs[index]!.targetName + ': ' + actualCount.toLocaleString('en-US') + ' rows imported')
    }
    console.log('Previous table copies retained with suffix ' + suffix + '.')
  } catch (error) {
    for (const spec of tableSpecs) {
      await database.query('DROP TABLE IF EXISTS ' + quoteIdentifier(spec.targetName + '__staging')).catch(() => undefined)
    }
    throw error
  }
}

try {
  await main()
} catch (error) {
  console.error('Taobao Base import failed:', error instanceof Error ? error.message : 'Unknown error')
  process.exitCode = 1
} finally {
  await database.end()
}
