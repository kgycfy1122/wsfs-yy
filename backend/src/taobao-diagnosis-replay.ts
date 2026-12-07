import { randomUUID } from 'node:crypto'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'
import { readPromotionSettings } from './promotion-rule-store.js'
import { acquireDiagnosisLock, releaseDiagnosisLock } from './taobao-diagnosis-journal.js'

type Entry = Record<string, unknown>
const active = new Set(['pending', 'running', 'failed'])

export function buildDiagnosisReplay(queues: Entry[][], dates: string[], ruleVersion: number, replayId = randomUUID()) {
  const now = new Date().toISOString()
  let sequence = queues.flat().reduce((max, entry) => {
    const value = BigInt(String(entry.sequence_number ?? 0))
    return value > max ? value : max
  }, 0n)
  let superseded = 0
  const retained = queues.map(queue => queue.map(entry => {
    if (!active.has(String(entry.status))) return entry
    superseded++
    const { product_ids: _ids, product_ids_deflate: _compressed, ...metadata } = entry
    return { ...metadata, status: 'superseded', superseded_by: replayId,
      updated_at: now, error_message: '已并入按历史日期顺序补诊断' }
  }))
  const ordered = [...new Set(dates)].sort()
  const jobs = ordered.map((date, index) => ({ id: randomUUID(), sequence_number: String(++sequence),
    upload_id: null, statistics_date: date, status: 'pending', attempts: 0, mode: 'replay',
    replay_id: replayId, all_products: true, reset_previous: index === 0, rule_version: ruleVersion,
    created_at: now, updated_at: now, summary: null, error_message: null }))
  return { queues: retained, jobs, superseded, replayId }
}

// Callers already holding the shared import/diagnosis lock can prepare within their own transaction.
export async function prepareDiagnosisReplay(connection: PoolConnection, force = false) {
  const [anchors] = await connection.query<RowDataPacket[]>(`SELECT \`商品ID\` AS id,
    \`诊断任务队列\` AS queue FROM \`诊断数据\` WHERE \`诊断任务队列\` IS NOT NULL FOR UPDATE`)
  if (!anchors.length) {
    const [first] = await connection.query<RowDataPacket[]>('SELECT `商品ID` AS id FROM `诊断数据` ORDER BY `商品ID` LIMIT 1')
    if (!first.length) throw new Error('没有诊断商品数据')
    anchors.push({ id: first[0]!.id, queue: [] } as RowDataPacket)
  }
  const queues = anchors.map(row => (typeof row.queue === 'string' ? JSON.parse(row.queue) : row.queue) as Entry[])
  const existing = queues.flat().filter(entry => entry.mode === 'replay' && active.has(String(entry.status)))
  if (existing.length && !force) return { resumed: true, replayId: existing[0]!.replay_id, pendingDates: existing.length }
  const [dates] = await connection.query<RowDataPacket[]>('SELECT DISTINCT CAST(`统计日期` AS CHAR) AS date FROM `参谋数据` ORDER BY date')
  if (!dates.length) throw new Error('没有参谋统计数据')
  const settings = await readPromotionSettings(connection)
  const result = buildDiagnosisReplay(queues, dates.map(row => String(row.date)), settings.version)
  for (const [index, row] of anchors.entries()) {
    const queue = [...result.queues[index]!, ...(index === 0 ? result.jobs : [])]
    await connection.query('UPDATE `诊断数据` SET `诊断任务队列` = CAST(? AS JSON) WHERE `商品ID` = ?', [JSON.stringify(queue), row.id])
  }
  return { resumed: false, replayId: result.replayId, pendingDates: result.jobs.length,
    firstDate: dates[0]!.date, lastDate: dates.at(-1)!.date, superseded: result.superseded, ruleVersion: settings.version }
}

export async function enqueueHistoricalDiagnosisReplay() {
  const connection = await database.getConnection()
  let locked = false
  try {
    locked = await acquireDiagnosisLock(connection)
    if (!locked) throw new Error('导入或诊断正在运行')
    await connection.beginTransaction()
    const result = await prepareDiagnosisReplay(connection)
    await connection.commit()
    return result
  } catch (error) { await connection.rollback(); throw error }
  finally { if (locked) await releaseDiagnosisLock(connection).catch(() => {}); connection.release() }
}
