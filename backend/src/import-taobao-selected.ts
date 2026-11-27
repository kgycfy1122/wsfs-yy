import { readFile } from 'node:fs/promises'
import type { RowDataPacket } from 'mysql2'
import { database } from './db.js'

type TableName = 'taobao_operation_data' | 'operation_table_10am_refresh'

type ParsedDump = {
  table: TableName
  columns: string[]
  rows: Array<Array<string | null>>
}

const expectedTables: TableName[] = [
  'taobao_operation_data',
  'operation_table_10am_refresh',
]

function parseDump(sql: string, expectedTable: TableName): ParsedDump {
  const header = /^\s*INSERT\s+INTO\s+"[^"]+"\."(?<table>[^"]+)"\s*\((?<columns>.*?)\)\s*VALUES\s*/is.exec(sql)
  if (!header || header.groups?.table !== expectedTable || !header.groups.columns) {
    throw new Error(`Unexpected SQL header; expected an INSERT for ${expectedTable}.`)
  }

  const columns = [...header.groups.columns.matchAll(/"([^"]+)"/g)].map((match) => match[1]!)
  if (
    columns.length === 0 ||
    columns[0] !== 'id' ||
    new Set(columns).size !== columns.length ||
    columns.some((column) => !/^[A-Za-z0-9_]+$/.test(column))
  ) {
    throw new Error(`Invalid or unsafe column list for ${expectedTable}.`)
  }

  let index = header[0].length
  const skipWhitespace = () => {
    while (/\s/.test(sql[index] ?? '')) index += 1
  }

  const parseString = (escapeBackslashes: boolean): string => {
    let value = ''
    index += 1

    while (index < sql.length) {
      const character = sql[index++]!
      if (character === "'") {
        if (sql[index] === "'") {
          value += "'"
          index += 1
          continue
        }
        return value
      }

      if (character !== '\\' || !escapeBackslashes) {
        value += character
        continue
      }

      const escaped = sql[index++]
      if (escaped === undefined) throw new Error('Unterminated escape sequence in SQL data.')
      const commonEscapes: Record<string, string> = {
        '0': '\0',
        b: '\b',
        f: '\f',
        n: '\n',
        r: '\r',
        t: '\t',
        v: '\v',
        '\\': '\\',
        "'": "'",
        '"': '"',
      }

      if (Object.hasOwn(commonEscapes, escaped)) {
        value += commonEscapes[escaped]
        continue
      }

      if (escaped === 'u' || escaped === 'U') {
        const length = escaped === 'u' ? 4 : 8
        const code = sql.slice(index, index + length)
        if (new RegExp(`^[0-9a-fA-F]{${length}}$`).test(code)) {
          value += String.fromCodePoint(Number.parseInt(code, 16))
          index += length
          continue
        }
      }

      if (/[0-7]/.test(escaped)) {
        const octalMatch = /^[0-7]{0,2}/.exec(sql.slice(index))?.[0] ?? ''
        value += String.fromCodePoint(Number.parseInt(escaped + octalMatch, 8))
        index += octalMatch.length
        continue
      }

      if (escaped === 'x') {
        const hexMatch = /^[0-9a-fA-F]{1,2}/.exec(sql.slice(index))?.[0]
        if (hexMatch) {
          value += String.fromCodePoint(Number.parseInt(hexMatch, 16))
          index += hexMatch.length
          continue
        }
      }

      value += escaped
    }

    throw new Error('Unterminated SQL string literal.')
  }

  const parseValue = (): string | null => {
    skipWhitespace()
    if (/^NULL\b/i.test(sql.slice(index))) {
      index += 4
      return null
    }

    const escapeString = (sql[index] === 'E' || sql[index] === 'e') && sql[index + 1] === "'"
    if (escapeString) index += 1
    if (sql[index] === "'") return parseString(escapeString)

    const start = index
    while (index < sql.length && sql[index] !== ',' && sql[index] !== ')') index += 1
    const value = sql.slice(start, index).trim()
    if (!value) throw new Error('Empty SQL value encountered.')
    return value
  }

  const rows: Array<Array<string | null>> = []
  while (true) {
    skipWhitespace()
    if (index >= sql.length || sql[index] === ';') break
    if (sql[index] !== '(') throw new Error(`Expected a row at offset ${index}.`)
    index += 1

    const row: Array<string | null> = []
    while (true) {
      row.push(parseValue())
      skipWhitespace()
      if (sql[index] === ',') {
        index += 1
        continue
      }
      if (sql[index] === ')') {
        index += 1
        break
      }
      throw new Error(`Expected a field separator at offset ${index}.`)
    }

    if (row.length !== columns.length) {
      throw new Error(`${expectedTable} row ${rows.length + 1} has ${row.length} values; expected ${columns.length}.`)
    }
    rows.push(row)

    skipWhitespace()
    if (sql[index] === ',') {
      index += 1
      continue
    }
    if (sql[index] === ';') {
      index += 1
      break
    }
    if (index === sql.length) break
    throw new Error(`Unexpected SQL content at offset ${index}.`)
  }

  if (rows.length === 0 || sql.slice(index).trim()) {
    throw new Error(`No complete data rows or unexpected trailing SQL for ${expectedTable}.`)
  }

  return { table: expectedTable, columns, rows }
}

async function assertTableMatches(connection: Awaited<ReturnType<typeof database.getConnection>>, dump: ParsedDump) {
  const [schema] = await connection.execute<Array<RowDataPacket & { COLUMN_NAME: string }>>(
    'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION',
    [dump.table],
  )
  const actualColumns = schema.map((column) => column.COLUMN_NAME)
  if (actualColumns.length !== dump.columns.length || actualColumns.some((column, index) => column !== dump.columns[index])) {
    throw new Error(`Database schema for ${dump.table} does not exactly match the selected SQL file.`)
  }
}

async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const paths = args.filter((argument) => argument !== '--dry-run')
  if (paths.length !== expectedTables.length) {
    throw new Error('Usage: npm run import:taobao-selected -- <taobao_operation_data.sql> <operation_table_10am_refresh.sql> [--dry-run]')
  }

  const dumps = await Promise.all(
    expectedTables.map(async (table, index) => parseDump(await readFile(paths[index]!, 'utf8'), table)),
  )

  if (dryRun) {
    for (const dump of dumps) {
      console.log(`${dump.table}: ${dump.rows.length} rows, ${dump.columns.length} columns (dry run)`)
    }
    return
  }

  const connection = await database.getConnection()
  let transactionStarted = false
  try {
    for (const dump of dumps) await assertTableMatches(connection, dump)
    await connection.beginTransaction()
    transactionStarted = true

    for (const dump of dumps) {
      const columnSql = dump.columns.map((column) => `\`${column}\``).join(', ')
      const placeholders = dump.columns.map(() => '?').join(', ')
      const updates = dump.columns
        .filter((column) => column !== 'id')
        .map((column) => `\`${column}\` = VALUES(\`${column}\`)`)
        .join(', ')
      const insertSql = `INSERT INTO \`${dump.table}\` (${columnSql}) VALUES (${placeholders}) ON DUPLICATE KEY UPDATE ${updates}`

      for (const row of dump.rows) await connection.execute(insertSql, row)
      console.log(`Imported ${dump.rows.length} rows into ${dump.table}.`)
    }

    await connection.commit()
    transactionStarted = false
  } catch (error) {
    if (transactionStarted) await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

try {
  await main()
} catch (error) {
  console.error('Taobao data import failed:', error instanceof Error ? error.message : 'Unknown error')
  process.exitCode = 1
} finally {
  await database.end()
}
