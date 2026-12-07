import { readdir, readFile } from 'node:fs/promises'
import type { RowDataPacket } from 'mysql2'
import { createPool } from 'mysql2/promise'
import { fileURLToPath } from 'node:url'
import { config } from './config.js'
import { applySpuDetailsSchema } from './spu-details-schema.js'

// Migration files are trusted repository SQL; some contain several statements.
const database = createPool({ host: config.database.host, port: config.database.port, user: config.database.user,
  password: config.database.password, database: config.database.name, charset: 'utf8mb4', multipleStatements: true })

interface MigrationRecord extends RowDataPacket {
  migration_name: string
}

const legacyLog = 'schema_migrations'
const currentLog = '数据库迁移记录'
const renameMigration = '071_rename_system_tables_to_chinese.sql'
const renamedTables = [
  ['jushuitan_sync_state', '聚水潭同步状态'],
  ['operations_rule_settings', '运营规则设置'],
  ['promotion_rule_settings', '推广规则设置'],
  [legacyLog, currentLog],
  ['upload_import_changes', '上传导入变更记录'],
  ['upload_imports', '上传导入记录'],
] as const

async function existingTables(names: readonly string[]) {
  const [rows] = await database.query<RowDataPacket[]>(
    'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?)',
    [names],
  )
  return new Set(rows.map(row => String(row.TABLE_NAME)))
}

try {
  const migrationsDirectory = fileURLToPath(new URL('../migrations/', import.meta.url))
  const migrations = (await readdir(migrationsDirectory))
    .filter((name) => /^\d+_[\w-]+\.sql$/.test(name))
    .sort((left, right) => left.localeCompare(right))
  const logs = await existingTables([legacyLog, currentLog])
  if (logs.has(legacyLog) && logs.has(currentLog)) {
    throw new Error('Both legacy and current migration history tables exist; resolve the conflict before proceeding')
  }
  let logTable = logs.has(currentLog) ? currentLog : legacyLog
  if (!logs.size) {
    const partiallyRenamed = await existingTables(renamedTables.map(([, current]) => current))
    if (partiallyRenamed.size) throw new Error('Migration history is missing while renamed system tables exist')
    await database.query(`
      CREATE TABLE \`schema_migrations\` (
        migration_name VARCHAR(255) NOT NULL,
        applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (migration_name)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
    `)
  }
  const [appliedRows] = await database.execute<MigrationRecord[]>(
    `SELECT migration_name FROM \`${logTable}\``,
  )
  const applied = new Set(appliedRows.map((row) => row.migration_name))

  for (const name of migrations) {
    if (applied.has(name)) continue
    const migration = await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8')
    if (name === renameMigration) {
      const tables = await existingTables(renamedTables.flatMap(([previous, current]) => [previous, current]))
      const before = renamedTables.every(([previous, current]) => tables.has(previous) && !tables.has(current))
      const after = renamedTables.every(([previous, current]) => !tables.has(previous) && tables.has(current))
      if (!before && !after) throw new Error('System table rename is in an inconsistent state; no tables were changed')
      if (before) await database.query(migration)
      // A crash after MySQL's atomic RENAME but before recording it is safe to resume.
      logTable = currentLog
    } else if (name === '084_scope_spu_details.sql') {
      await applySpuDetailsSchema(database, migration)
    } else {
      await database.query(migration)
    }
    await database.execute(`INSERT INTO \`${logTable}\` (migration_name) VALUES (?)`, [name])
    console.log(`Applied database migration: ${name}`)
  }
} catch (error) {
  console.error('Database migration failed:', error instanceof Error ? error.message : 'Unknown error')
  process.exitCode = 1
} finally {
  await database.end()
}
