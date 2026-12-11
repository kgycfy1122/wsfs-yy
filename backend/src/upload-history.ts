import { randomUUID } from 'node:crypto'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'
import { redisClient } from './redis.js'
import { isUploadKind, UploadValidationError, validateUploadName, type UploadKind, type UploadReceipt } from './uploads.js'

const stopKey = (id: string) => `operations:uploads:stop:${id}`
const stopVersionKey = (owner: string) => `operations:uploads:stop-version:${owner}`
const localStops = new Set<string>()

interface ImportRow extends RowDataPacket {
  id: string
  user_id: string
  kind: UploadKind
  original_name: string
  status: string
  file_id: string | null
  processed_rows: number
  total_rows: number
}
const publicImport = (row: ImportRow) => ({ id: row.id, kind: row.kind, originalName: row.original_name, status: row.status, processedRows: row.processed_rows, totalRows: row.total_rows })
const validateId = (id: string) => {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) throw new UploadValidationError('上传记录不存在。')
}

export async function getUploadImport(id: string, owner: string) {
  validateId(id)
  const [rows] = await database.execute<ImportRow[]>('SELECT * FROM 上传导入记录 WHERE id = ? AND user_id = ?', [id, owner])
  if (!rows[0]) throw new UploadValidationError('上传记录不存在。')
  return rows[0]
}

export async function getUploadHistory(owner: string) {
  const [running] = await database.execute<ImportRow[]>("SELECT * FROM 上传导入记录 WHERE user_id = ? AND status IN ('uploading', 'receiving', 'processing', 'stopping') ORDER BY sequence_number", [owner])
  return {
    activeUploads: running.map(publicImport),
  }
}

export async function recoverInterruptedUploadImports() {
  // An archived import can be reopened for review; keep it retryable if that review was interrupted.
  const [result] = await database.execute<import('mysql2').ResultSetHeader>(`
    UPDATE 上传导入记录
    SET status = CASE
        WHEN stop_requested OR status = 'stopping' OR finished_at IS NOT NULL THEN 'stopped'
        ELSE 'failed'
      END,
      finished_at = CURRENT_TIMESTAMP(3)
    WHERE status IN ('uploading', 'receiving', 'processing', 'stopping')
  `)
  return result.affectedRows
}

export async function createUploadImport(owner: string, kind: unknown, originalName: unknown) {
  if (!isUploadKind(kind) || typeof originalName !== 'string') throw new UploadValidationError('请选择有效的上传类型和文件。')
  validateUploadName(originalName)
  const id = randomUUID()
  await database.execute('INSERT INTO 上传导入记录 (id, user_id, kind, original_name) VALUES (?, ?, ?, ?)', [id, owner, kind, originalName])
  return publicImport(await getUploadImport(id, owner))
}

export async function stopUploadImports(owner: string, onlyId?: string) {
  if (onlyId) await getUploadImport(onlyId, owner)
  else {
    await redisClient.incr(stopVersionKey(owner))
    await redisClient.expire(stopVersionKey(owner), 86400)
  }
  const [rows] = await database.execute<ImportRow[]>(`SELECT * FROM 上传导入记录 WHERE user_id = ? AND status IN ('uploading', 'receiving', 'processing', 'stopping')${onlyId ? ' AND id = ?' : ''}`, onlyId ? [owner, onlyId] : [owner])
  for (const row of rows) {
    localStops.add(row.id)
    await redisClient.set(stopKey(row.id), '1', { EX: 86400 })
    await database.execute("UPDATE 上传导入记录 SET stop_requested = TRUE, finished_at = IF(status IN ('uploading', 'receiving'), CURRENT_TIMESTAMP(3), finished_at), status = IF(status IN ('uploading', 'receiving'), 'stopped', 'stopping') WHERE id = ? AND status IN ('uploading', 'receiving', 'processing', 'stopping')", [row.id])
  }
  const uploads = await Promise.all(rows.map(async (row) => {
    const current = await getUploadImport(row.id, owner)
    if (!['processing', 'stopping'].includes(current.status)) localStops.delete(row.id)
    return publicImport(current)
  }))
  return { ...await getUploadHistory(owner), uploads }
}

export interface UploadImportControl {
  id: string
  disconnect: () => void
  shouldStop: () => Promise<boolean>
  fail: () => Promise<void>
  finish: (connection: PoolConnection, processed: number, total: number, stopped: boolean) => Promise<void>
}

export const uploadStopVersion = (owner: string) => redisClient.get(stopVersionKey(owner))

function makeControl(row: ImportRow): UploadImportControl {
  let disconnected = false
  return {
    id: row.id,
    disconnect: () => { disconnected = true },
    shouldStop: async () => disconnected || localStops.has(row.id) || await redisClient.get(stopKey(row.id)) === '1',
    fail: async () => {
      const previous = row.status === 'completed' || row.status === 'stopped' ? row.status : 'failed'
      await database.execute("UPDATE 上传导入记录 SET status = IF(stop_requested OR ?, 'stopped', ?), finished_at = CURRENT_TIMESTAMP(3) WHERE id = ? AND status IN ('uploading', 'receiving', 'processing', 'stopping')", [disconnected || localStops.has(row.id), previous, row.id])
      localStops.delete(row.id)
    },
    finish: async (connection, processed, total, stopped) => {
      await connection.execute('UPDATE 上传导入记录 SET status = ?, processed_rows = ?, total_rows = GREATEST(total_rows, ?), finished_at = CURRENT_TIMESTAMP(3) WHERE id = ?', [stopped || row.status === 'stopped' ? 'stopped' : 'completed', row.processed_rows + processed, row.processed_rows + total, row.id])
      localStops.delete(row.id)
    },
  }
}

export async function claimUploadImport(id: string, owner: string, kind: string, name: string) {
  const row = await getUploadImport(id, owner)
  if (row.kind !== kind || row.original_name !== name || !['uploading', 'stopped'].includes(row.status)) throw new UploadValidationError('上传记录与文件不匹配，或本次上传已经结束。')
  if (row.status === 'stopped' && (row.file_id || row.processed_rows)) throw new UploadValidationError('这次上传已经停止，请重新选择文件。')
  if (row.status === 'uploading') {
    const [claimed] = await database.execute<import('mysql2').ResultSetHeader>("UPDATE 上传导入记录 SET status = 'receiving' WHERE id = ? AND status = 'uploading'", [id])
    if (!claimed.affectedRows) throw new UploadValidationError('本次上传已开始处理或已经停止。')
  }
  return { row, control: makeControl(row) }
}

export async function beginUploadImport(id: string, owner: string, file: UploadReceipt) {
  const row = await getUploadImport(id, owner)
  if (row.status === 'stopped' || row.status === 'stopping') {
    await database.execute('UPDATE 上传导入记录 SET file_id = COALESCE(file_id, ?) WHERE id = ?', [file.id, id])
    return false
  }
  if (row.status !== 'receiving') throw new UploadValidationError('本次上传已经处理，请勿重复提交。')
  const [result] = await database.execute<import('mysql2').ResultSetHeader>("UPDATE 上传导入记录 SET status = 'processing', file_id = ? WHERE id = ? AND status = 'receiving'", [file.id, id])
  return result.affectedRows === 1
}

export async function archivedImportControl(fileId: string, owner: string) {
  const [rows] = await database.execute<ImportRow[]>('SELECT * FROM 上传导入记录 WHERE file_id = ? AND user_id = ? LIMIT 1', [fileId, owner])
  const row = rows[0]
  if (!row) return undefined
  if (row.status !== 'completed' && row.status !== 'stopped') throw new UploadValidationError('这次上传正在处理或无法继续')
  localStops.delete(row.id)
  await redisClient.del(stopKey(row.id))
  const [result] = await database.execute<import('mysql2').ResultSetHeader>("UPDATE 上传导入记录 SET status = 'processing', stop_requested = FALSE WHERE id = ? AND status IN ('completed', 'stopped')", [row.id])
  if (!result.affectedRows) throw new UploadValidationError('这次上传正在处理或无法继续')
  return makeControl(row)
}

export async function finishArchivedUpload(control: UploadImportControl) {
  const connection = await database.getConnection()
  try {
    await connection.beginTransaction()
    const stopped = await control.shouldStop()
    await control.finish(connection, 0, 0, stopped)
    await connection.commit()
    return stopped
  } catch (error) { await connection.rollback(); throw error } finally { connection.release() }
}

export const uploadImportView = publicImport
