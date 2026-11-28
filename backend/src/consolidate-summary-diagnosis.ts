import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'
import { config } from './config.js'

const phase = process.argv.includes('--prepare') ? 'prepare' : process.argv.includes('--retire') ? 'retire' : 'preview'
const apply = process.argv.includes('--apply')
const connection = await database.getConnection()
let locked = false
try {
  const [locks] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?, 30) AS acquired', [`taobao-diagnosis:${config.database.name}`.slice(0, 64)])
  if (Number(locks[0]?.acquired) !== 1) throw new Error('Diagnosis work is busy; migration was not started')
  locked = true
  const [tables] = await connection.query<RowDataPacket[]>("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('taobao_diagnosis_jobs','taobao_diagnosis_results')")
  if (tables.length !== 2) throw new Error('Expected both legacy tables; inspect the migration state before proceeding')
  const [jobs] = await connection.query<RowDataPacket[]>('SELECT *, CAST(statistics_date AS CHAR) AS statistics_date FROM taobao_diagnosis_jobs ORDER BY sequence_number')
  const [results] = await connection.query<RowDataPacket[]>('SELECT * FROM taobao_diagnosis_results ORDER BY job_id, product_id, channel')
  const [rows] = await connection.query<RowDataPacket[]>('SELECT * FROM `运营汇总表` ORDER BY `商品ID`')
  if (jobs.length && !rows.length) throw new Error('Cannot move historical tasks into an empty product registry')
  const decode = (value: unknown) => typeof value === 'string' ? JSON.parse(value) as unknown : value
  if (phase === 'retire') {
    const byProduct = new Map(rows.map(row => [String(row['商品ID']), row]))
    for (const row of rows) {
      const history = decode(row['诊断任务记录']) as Array<Record<string, unknown>> | null
      for (const job of jobs) {
        const migrated = history?.find(item => item.id === job.id)
        if (!migrated || String(migrated.sequence_number) !== String(job.sequence_number)
          || migrated.status !== job.status || Number(migrated.attempts) !== Number(job.attempts)
          || migrated.upload_id !== job.upload_id || migrated.statistics_date !== job.statistics_date
          || migrated.error_message !== job.error_message || !isDeepStrictEqual(migrated.summary, decode(job.summary))) {
          throw new Error('Legacy task verification failed; the old tables were retained')
        }
      }
    }
    for (const result of results) {
      const history = decode(byProduct.get(String(result.product_id))?.['诊断任务记录']) as Array<Record<string, unknown>> | null
      const migrated = history?.find(item => item.id === result.job_id)
      if (!migrated || !isDeepStrictEqual(migrated[String(result.channel)], decode(result.state))) {
        throw new Error('Legacy result verification failed; the old tables were retained')
      }
    }
  }
  console.log(JSON.stringify({ phase, apply, products: rows.length, jobs: jobs.length, results: results.length }))
  if (apply && phase !== 'preview') {
    const directory = resolve(config.uploadDirectory, '.summary-diagnosis-migration', randomUUID())
    await mkdir(directory, { recursive: true })
    const snapshot = JSON.stringify({ rows, jobs, results })
    await writeFile(resolve(directory, 'before.json'), snapshot, { flag: 'wx' })
    await writeFile(resolve(directory, 'verification.json'), JSON.stringify({ phase, sha256: createHash('sha256').update(snapshot).digest('hex') }), { flag: 'wx' })
    const migration = phase === 'prepare' ? '048_consolidate_summary_diagnosis.sql' : '049_retire_diagnosis_tables.sql'
    const [applied] = await connection.query<RowDataPacket[]>('SELECT migration_name FROM schema_migrations WHERE migration_name=?', [migration])
    if (applied.length) throw new Error('This migration is already recorded; no migration was replayed')
    const sql = await readFile(new URL('../migrations/' + migration, import.meta.url), 'utf8')
    // Execute only the selected migration, never unrelated pending historical migrations.
    for (const statement of sql.split(';').map(part => part.trim()).filter(Boolean)) await connection.query(statement)
    await connection.execute('INSERT INTO schema_migrations (migration_name) VALUES (?)', [migration])
    console.log(JSON.stringify({ applied: migration, backup: directory }))
  }
} finally {
  if (locked) await connection.query('SELECT RELEASE_LOCK(?)', [`taobao-diagnosis:${config.database.name}`.slice(0, 64)])
  connection.release()
  await database.end()
}
