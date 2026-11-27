import { readdir, readFile } from 'node:fs/promises'
import type { RowDataPacket } from 'mysql2'
import { fileURLToPath } from 'node:url'
import { database } from './db.js'

interface MigrationRecord extends RowDataPacket {
  migration_name: string
}

try {
  const migrationsDirectory = fileURLToPath(new URL('../migrations/', import.meta.url))
  const migrations = (await readdir(migrationsDirectory))
    .filter((name) => /^\d+_[\w-]+\.sql$/.test(name))
    .sort((left, right) => left.localeCompare(right))
  await database.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      migration_name VARCHAR(255) NOT NULL,
      applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (migration_name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `)
  const [appliedRows] = await database.execute<MigrationRecord[]>(
    'SELECT migration_name FROM schema_migrations',
  )
  const applied = new Set(appliedRows.map((row) => row.migration_name))

  for (const name of migrations) {
    if (applied.has(name)) continue
    const migration = await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8')
    await database.query(migration)
    await database.execute('INSERT INTO schema_migrations (migration_name) VALUES (?)', [name])
    console.log(`Applied database migration: ${name}`)
  }
} catch (error) {
  console.error('Database migration failed:', error instanceof Error ? error.message : 'Unknown error')
  process.exitCode = 1
} finally {
  await database.end()
}
