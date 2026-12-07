import { randomUUID } from 'node:crypto'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { config } from './config.js'
import type { DiagnosisState } from './taobao-diagnosis-rules.js'
import { encodeJobProducts, decodeJobProducts } from './diagnosis-job-membership.js'

export interface DiagnosisJob extends RowDataPacket {
  id: string
  sequence_number: string
  upload_id: string | null
  statistics_date: string
  status: string
  attempts: number
  mode?: 'import' | 'regenerate' | 'replay' | null
  rule_version?: number | null
  reset_previous?: number | boolean | null
  replay_id?: string | null
}

const taskColumns = `id CHAR(36) PATH '$.id', sequence_number BIGINT PATH '$.sequence_number',
  upload_id CHAR(36) PATH '$.upload_id' NULL ON EMPTY,
  statistics_date CHAR(10) PATH '$.statistics_date', status VARCHAR(24) PATH '$.status',
  attempts INT PATH '$.attempts', mode VARCHAR(24) PATH '$.mode' NULL ON EMPTY,
  rule_version INT PATH '$.rule_version' NULL ON EMPTY,
  reset_previous BOOLEAN PATH '$.reset_previous' NULL ON EMPTY,
  replay_id CHAR(36) PATH '$.replay_id' NULL ON EMPTY`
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
    CAST(j.sequence_number AS CHAR) AS sequence_number, j.upload_id, j.statistics_date, j.status, j.attempts, j.mode, j.rule_version, j.reset_previous, j.replay_id
    FROM \`诊断数据\` s JOIN JSON_TABLE(COALESCE(s.\`诊断任务队列\`, JSON_ARRAY()), '$[*]'
      COLUMNS (${taskColumns})) j ON TRUE WHERE s.\`诊断任务队列\` IS NOT NULL) tasks ORDER BY statistics_date, CAST(sequence_number AS UNSIGNED)`)
  return jobs
}

export async function appendDiagnosisJob(connection: PoolConnection, uploadId?: string, mode: 'import' | 'regenerate' = 'import', ruleVersion?: number, statisticsDate?: string) {
  const [dates] = await connection.query<RowDataPacket[]>('SELECT CAST(MAX(`统计日期`) AS CHAR) AS as_of FROM `参谋数据`')
  if (!dates[0]?.as_of) return
  const [anchors] = await connection.query<RowDataPacket[]>('SELECT `商品ID` AS id FROM `诊断数据` WHERE `诊断任务队列` IS NOT NULL LIMIT 1')
  let anchor = anchors[0]?.id as string | undefined
  if (!anchor) {
    const [first] = await connection.query<RowDataPacket[]>('SELECT `商品ID` AS id FROM `诊断数据` ORDER BY `商品ID` LIMIT 1')
    anchor = first[0]?.id as string | undefined
    if (!anchor) return
    await connection.query('UPDATE `诊断数据` SET `诊断任务队列` = JSON_ARRAY() WHERE `商品ID` = ?', [anchor])
  }
  const jobs = await readDiagnosisJobs(connection)
  const sequence = jobs.reduce((max, job) => BigInt(job.sequence_number) > max ? BigInt(job.sequence_number) : max, 0n) + 1n
  const [products] = await connection.query<RowDataPacket[]>('SELECT `商品ID` AS id FROM `诊断数据`')
  const now = new Date().toISOString()
  const job = { id: randomUUID(), sequence_number: sequence.toString(), upload_id: uploadId ?? null,
    statistics_date: statisticsDate ?? dates[0].as_of, status: 'pending', attempts: 0, mode,
    ...(ruleVersion !== undefined ? { rule_version: ruleVersion } : {}),
    created_at: now, updated_at: now, summary: null, error_message: null,
    ...encodeJobProducts(products.map(product => String(product.id))) }
  await connection.query(`UPDATE \`诊断数据\` SET \`诊断任务队列\` =
    JSON_SET(\`诊断任务队列\`, CONCAT('$[', JSON_LENGTH(\`诊断任务队列\`), ']'), CAST(? AS JSON)) WHERE \`商品ID\` = ?`, [JSON.stringify(job), anchor])
  return job
}

export async function updateDiagnosisJob(connection: PoolConnection, id: string, values: Record<string, unknown>, completed = false, historyProducts?: string[]) {
  const [matches] = await connection.query<RowDataPacket[]>(`SELECT s.\`商品ID\` AS anchor, j.ordinal, j.entry
    FROM \`诊断数据\` s JOIN JSON_TABLE(COALESCE(s.\`诊断任务队列\`, JSON_ARRAY()), '$[*]'
      COLUMNS (ordinal FOR ORDINALITY, id CHAR(36) PATH '$.id', entry JSON PATH '$')) j ON j.id = ?
    WHERE s.\`诊断任务队列\` IS NOT NULL LIMIT 1`, [id])
  const match = matches[0]
  if (!match) return
  const job = (typeof match.entry === 'string' ? JSON.parse(match.entry) : match.entry) as Record<string, unknown>
  const patch = { ...values, updated_at: new Date().toISOString() }
  const updated: Record<string, unknown> = { ...job, ...patch }
  const products = job.mode === 'replay' ? historyProducts : decodeJobProducts(job)
  if (completed || values.status === 'superseded') { delete updated.product_ids; delete updated.product_ids_deflate }
  await connection.query(`UPDATE \`诊断数据\` SET \`诊断任务队列\` = JSON_SET(\`诊断任务队列\`, ?, CAST(? AS JSON)) WHERE \`商品ID\` = ?`,
    [`$[${Number(match.ordinal) - 1}]`, JSON.stringify(updated), match.anchor])
  // History snapshots are written by the worker, never by the upload's completion path.
  if (!completed && values.status !== 'invalidated') return
  if (completed && products && !job.legacy) {
    if (!products.length) return
    const { product_ids: _ids, legacy: _legacy, ...entry } = updated
    await connection.query('UPDATE `诊断数据` SET `诊断任务记录` = JSON_ARRAY() WHERE `商品ID` IN (?) AND `诊断任务记录` IS NULL', [products])
    await connection.query(`UPDATE \`诊断数据\` s SET s.\`诊断任务记录\` = JSON_SET(s.\`诊断任务记录\`,
      CONCAT('$[', JSON_LENGTH(s.\`诊断任务记录\`), ']'), JSON_SET(CAST(? AS JSON),
        '$.crowd', COALESCE(s.\`人群诊断状态\`, CAST('null' AS JSON)),
        '$.keyword', COALESCE(s.\`关键词诊断状态\`, CAST('null' AS JSON)))) WHERE s.\`商品ID\` IN (?)`, [JSON.stringify(entry), products])
    return
  }
  const entries = Object.entries(patch)
  const paths = entries.map(([key]) => `CONCAT('$[', j.ordinal - 1, '].${key}'), CAST(? AS JSON)`)
  if (completed) paths.push("CONCAT('$[', j.ordinal - 1, '].crowd'), COALESCE(s.`人群诊断状态`, CAST('null' AS JSON))",
    "CONCAT('$[', j.ordinal - 1, '].keyword'), COALESCE(s.`关键词诊断状态`, CAST('null' AS JSON))")
  await connection.query(`UPDATE \`诊断数据\` s JOIN JSON_TABLE(COALESCE(s.\`诊断任务记录\`, JSON_ARRAY()), '$[*]'
    COLUMNS (ordinal FOR ORDINALITY, id CHAR(36) PATH '$.id')) j ON j.id = ?
    SET s.\`诊断任务记录\` = JSON_SET(s.\`诊断任务记录\`, ${paths.join(', ')})`,
  [id, ...entries.map(([, value]) => JSON.stringify(value))])
}

export async function readHistoricalDiagnosisStates(connection: PoolConnection) {
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT id, crowd, keyword FROM (
    SELECT s.\`商品ID\` AS id, j.crowd, j.keyword,
      ROW_NUMBER() OVER (PARTITION BY s.\`商品ID\` ORDER BY j.sequence_number DESC) AS position
    FROM \`诊断数据\` s JOIN JSON_TABLE(COALESCE(s.\`诊断任务记录\`, JSON_ARRAY()), '$[*]'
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
