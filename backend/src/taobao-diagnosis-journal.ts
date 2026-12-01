import { randomUUID } from 'node:crypto'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { config } from './config.js'
import type { DiagnosisState } from './taobao-diagnosis-rules.js'

export interface DiagnosisJob extends RowDataPacket {
  id: string
  sequence_number: string
  upload_id: string | null
  statistics_date: string
  status: string
  attempts: number
  mode?: 'import' | 'regenerate' | null
}

const taskColumns = `id CHAR(36) PATH '$.id', sequence_number BIGINT PATH '$.sequence_number',
  upload_id CHAR(36) PATH '$.upload_id' NULL ON EMPTY,
  statistics_date CHAR(10) PATH '$.statistics_date', status VARCHAR(24) PATH '$.status',
  attempts INT PATH '$.attempts', mode VARCHAR(24) PATH '$.mode' NULL ON EMPTY`
const lockName = () => `taobao-diagnosis:${config.database.name}`.slice(0, 64)

export async function acquireDiagnosisLock(connection: PoolConnection, timeout = 30) {
  const [locks] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?, ?) AS acquired', [lockName(), timeout])
  return Number(locks[0]?.acquired) === 1
}

export async function releaseDiagnosisLock(connection: PoolConnection) {
  await connection.query('SELECT RELEASE_LOCK(?)', [lockName()])
}

export async function readDiagnosisJobs(connection: PoolConnection) {
  const [jobs] = await connection.query<DiagnosisJob[]>(`SELECT * FROM (SELECT DISTINCT j.id,
    CAST(j.sequence_number AS CHAR) AS sequence_number, j.upload_id, j.statistics_date, j.status, j.attempts, j.mode
    FROM \`运营汇总表\` s JOIN JSON_TABLE(COALESCE(s.\`诊断任务记录\`, JSON_ARRAY()), '$[*]'
      COLUMNS (${taskColumns})) j ON TRUE) tasks ORDER BY CAST(sequence_number AS UNSIGNED)`)
  return jobs
}

export async function appendDiagnosisJob(connection: PoolConnection, uploadId?: string, mode: 'import' | 'regenerate' = 'import') {
  const [dates] = await connection.query<RowDataPacket[]>('SELECT CAST(MAX(`统计日期`) AS CHAR) AS as_of FROM `运营主表`')
  if (!dates[0]?.as_of) return
  const jobs = await readDiagnosisJobs(connection)
  const sequence = jobs.reduce((max, job) => BigInt(job.sequence_number) > max ? BigInt(job.sequence_number) : max, 0n) + 1n
  const now = new Date().toISOString()
  const job = { id: randomUUID(), sequence_number: sequence.toString(), upload_id: uploadId ?? null,
    statistics_date: dates[0].as_of, status: 'pending', attempts: 0, mode,
    created_at: now, updated_at: now, summary: null, error_message: null, crowd: null, keyword: null }
  await connection.query(`UPDATE \`运营汇总表\` SET \`诊断任务记录\` =
    JSON_ARRAY_APPEND(COALESCE(\`诊断任务记录\`, JSON_ARRAY()), '$', CAST(? AS JSON))`, [JSON.stringify(job)])
  return job
}

export async function updateDiagnosisJob(connection: PoolConnection, id: string, values: Record<string, unknown>, completed = false) {
  const patch = { ...values, updated_at: new Date().toISOString() }
  const entries = Object.entries(patch)
  const paths = entries.map(([key]) => `CONCAT('$[', j.ordinal - 1, '].${key}'), CAST(? AS JSON)`)
  if (completed) paths.push("CONCAT('$[', j.ordinal - 1, '].crowd'), COALESCE(s.`人群诊断状态`, CAST('null' AS JSON))",
    "CONCAT('$[', j.ordinal - 1, '].keyword'), COALESCE(s.`关键词诊断状态`, CAST('null' AS JSON))")
  await connection.query(`UPDATE \`运营汇总表\` s JOIN JSON_TABLE(COALESCE(s.\`诊断任务记录\`, JSON_ARRAY()), '$[*]'
    COLUMNS (ordinal FOR ORDINALITY, id CHAR(36) PATH '$.id')) j ON j.id = ?
    SET s.\`诊断任务记录\` = JSON_SET(s.\`诊断任务记录\`, ${paths.join(', ')})`,
  [id, ...entries.map(([, value]) => JSON.stringify(value))])
}

export async function readHistoricalDiagnosisStates(connection: PoolConnection) {
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT id, crowd, keyword FROM (
    SELECT s.\`商品ID\` AS id, j.crowd, j.keyword,
      ROW_NUMBER() OVER (PARTITION BY s.\`商品ID\` ORDER BY j.sequence_number DESC) AS position
    FROM \`运营汇总表\` s JOIN JSON_TABLE(COALESCE(s.\`诊断任务记录\`, JSON_ARRAY()), '$[*]'
      COLUMNS (sequence_number BIGINT PATH '$.sequence_number', status VARCHAR(24) PATH '$.status',
        crowd JSON PATH '$.crowd' NULL ON EMPTY, keyword JSON PATH '$.keyword' NULL ON EMPTY)) j ON TRUE
    WHERE j.status = 'completed'
  ) history WHERE position = 1`)
  const states = new Map<string, DiagnosisState>()
  for (const row of rows) for (const channel of ['crowd', 'keyword'] as const) {
    const value = typeof row[channel] === 'string' ? JSON.parse(row[channel]) as DiagnosisState | null : row[channel] as DiagnosisState | null
    if (value) states.set(JSON.stringify([String(row.id), channel]), value)
  }
  return states
}
